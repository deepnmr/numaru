// Runs the Linux screen scenarios in a container on a remote Linux host with rootless Podman.
//
//   NUMARU_SCREEN_LINUX_SSH     ssh destination of the host (required)
//   NUMARU_SCREEN_LINUX_DIR     folder on the host for this test only; relative to the remote
//                               home unless absolute (required)
//   NUMARU_SCREEN_LINUX_NAME    prefix of image and container names (default numaru-screen-linux)
//   NUMARU_SCREEN_LINUX_CPUS    CPU list for taskset (default 0-3)
//   NUMARU_SCREEN_LINUX_MEMORY  memory limit of a container (default 6g)
//
// scripts/screen/os-test.mjs calls run(platform, scenario). From the command line:
//   node scripts/screen/linux/remote.mjs build | inventory | clean | conformance
//   node scripts/screen/linux/remote.mjs run <x11|wayland> <scenario>
//
// Only the helper, the test files and numaru's sources are copied to the host. No secret is
// sent, nothing but the test folder is mounted, the containers have no network, and nothing
// outside the test folder and the named images is created.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);
const copied = [
  "native/screen-helper/linux",
  "scripts/screen/linux",
  "src",
  "test/support/fake-api.ts",
  "test/screen/conformance.mjs",
];
const marker = "@@numaru-screen@@";

function settings() {
  const env = process.env;
  const value = {
    ssh: env.NUMARU_SCREEN_LINUX_SSH ?? "",
    dir: env.NUMARU_SCREEN_LINUX_DIR ?? "",
    name: env.NUMARU_SCREEN_LINUX_NAME ?? "numaru-screen-linux",
    cpus: env.NUMARU_SCREEN_LINUX_CPUS ?? "0-3",
    memory: env.NUMARU_SCREEN_LINUX_MEMORY ?? "6g",
  };
  const problems = [];
  if (!/^[A-Za-z0-9_.@-]+$/.test(value.ssh))
    problems.push("NUMARU_SCREEN_LINUX_SSH is not set to an ssh destination");
  if (
    !/^[A-Za-z0-9_./-]+$/.test(value.dir) ||
    value.dir.split("/").includes("..") ||
    value.dir.replaceAll("/", "") === ""
  )
    problems.push("NUMARU_SCREEN_LINUX_DIR is not set to a plain folder path");
  if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(value.name))
    problems.push("NUMARU_SCREEN_LINUX_NAME is not a plain name");
  if (!/^[0-9,-]+$/.test(value.cpus))
    problems.push("NUMARU_SCREEN_LINUX_CPUS is not a CPU list");
  if (!/^[0-9]+[mg]$/.test(value.memory))
    problems.push("NUMARU_SCREEN_LINUX_MEMORY is not like 6g");
  return { value, problems };
}

/** Runs a script on the host through `sh -s`. Whatever a login prints before it is cut off. */
function remote(config, script, { input, timeoutMs = 120_000 } = {}) {
  const options = [
    "-T",
    "-oBatchMode=yes",
    "-oForwardX11=no",
    "-oForwardAgent=no",
    "-oClearAllForwardings=yes",
    "-oConnectTimeout=15",
  ];
  const command =
    input === undefined
      ? "sh -s"
      : `sh -c '${script.replaceAll("'", "'\\''")}'`;
  const result = spawnSync("ssh", [...options, config.ssh, command], {
    input: input ?? script,
    encoding: input === undefined ? "utf8" : "buffer",
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
  });
  // What the login prints goes to standard error or comes before the marker: both are dropped.
  const out = String(result.stdout ?? "");
  const at = out.indexOf(marker);
  return {
    code: result.status ?? (result.error ? 255 : 1),
    output:
      at === -1
        ? out + String(result.stderr ?? "")
        : out.slice(at + marker.length).replace(/^\n/, ""),
    reached: at !== -1,
  };
}

const enter = (config) =>
  `echo '${marker}'; exec 2>&1; set -eu; mkdir -p ${config.dir}; cd ${config.dir}`;

/** Replaces the remote copy of the files a scenario needs. */
function sync(config) {
  const tar = spawnSync("tar", ["--no-xattrs", "-cf", "-", ...copied], {
    cwd: repoRoot,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (tar.status !== 0)
    return {
      code: 1,
      output: "could not pack the files: " + String(tar.stderr),
      reached: true,
    };
  return remote(
    config,
    `${enter(config)}; rm -rf work.new; mkdir work.new; tar -xf - -C work.new 2>/dev/null; rm -rf work; mv work.new work; echo synced`,
    { input: tar.stdout },
  );
}

const image = (config) => `${config.name}-tests`;
const container = (config, cpus, name, command) =>
  [
    `taskset -c ${cpus} podman run --rm --name ${config.name}-${name} --timeout 300 --memory ${config.memory}`,
    `--pids-limit 2048 --network none -v "$PWD/work:/work:ro,Z" ${image(config)}`,
    `taskset -c ${cpus} ${command}`,
  ].join(" ");

function record(name, text) {
  const dir = process.env.NUMARU_EVIDENCE_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `linux-${name}.txt`), text);
}

function unreachable(what, result) {
  const text = `NOT-VERIFIED: ${what}: ${result.output.trim().split("\n").slice(-2).join(" | ")}\n`;
  process.stdout.write(text);
  return 77;
}

function inContainer(config, label, command, timeoutMs = 330_000) {
  const synced = sync(config);
  if (!synced.reached || synced.code !== 0)
    return unreachable(
      "the remote host could not be reached or the files could not be copied",
      synced,
    );
  const script = [
    enter(config),
    `if ! podman image exists ${image(config)}; then echo "NOT-VERIFIED: the test image ${image(config)} is missing; run: node scripts/screen/linux/remote.mjs build"; exit 77; fi`,
    container(config, config.cpus, label, command),
  ].join("\n");
  const result = remote(config, script, { timeoutMs });
  if (!result.reached)
    return unreachable("the remote host could not be reached", result);
  process.stdout.write(result.output);
  record(
    label,
    `# ${new Date().toISOString()} exit ${result.code}\n# ${command}\n${result.output}`,
  );
  return result.code;
}

/** Runs one scenario in a fresh container and returns its exit code (0 pass, 77 not verified). */
export function run(platform, scenario) {
  const { value: config, problems } = settings();
  if (problems.length > 0) {
    process.stdout.write(`NOT-VERIFIED: ${problems.join("; ")}\n`);
    return 77;
  }
  if (
    !/^(x11|wayland)$/.test(String(platform)) ||
    !/^[a-z0-9-]{3,40}$/.test(String(scenario))
  ) {
    process.stdout.write("usage: <x11|wayland> <scenario>\n");
    return 2;
  }
  return inContainer(
    config,
    scenario,
    `/bin/sh /work/scripts/screen/linux/entry.sh ${platform} ${scenario}`,
  );
}

function admin(action, rest) {
  const { value: config, problems } = settings();
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    return 2;
  }
  const show = (result) => {
    process.stdout.write(result.output);
    return result.reached ? result.code : 255;
  };
  const listing = `podman ps -a --format '{{.Names}} {{.Image}} {{.Status}}'; echo --; podman images -a --format '{{.Repository}} {{.ID}} {{.Size}}'; echo --; if [ -d ${config.dir} ]; then ls -la ${config.dir}; else echo '${config.dir}: absent'; fi`;
  switch (action) {
    case "run":
      return run(rest[0], rest[1]);
    case "conformance":
      // The TypeScript side's own protocol check, against the real helper under Xvfb.
      return inContainer(
        config,
        "conformance",
        "/bin/sh /work/scripts/screen/linux/entry.sh x11 conformance",
      );
    case "build": {
      const synced = sync(config);
      if (synced.code !== 0) return show(synced);
      return show(
        remote(
          config,
          `${enter(config)}; NAME=${config.name} CPUS=${config.cpus} MEMORY=${config.memory} sh work/scripts/screen/linux/image.sh 2>&1`,
          { timeoutMs: 1_800_000 },
        ),
      );
    }
    case "inventory":
      return show(remote(config, `echo '${marker}'; exec 2>&1; ${listing}`));
    case "clean":
      // Removes exactly what build and run created, by name. Never a prune.
      return show(
        remote(
          config,
          [
            `echo '${marker}'; exec 2>&1`,
            `for c in $(podman ps -a --format '{{.Names}}' | grep -E '^${config.name}-[a-z0-9-]+$' || true); do podman rm -f "$c"; done`,
            `for i in ${config.name}-tests ${config.name}-base; do if podman image exists "$i"; then podman rmi "$i"; fi; done`,
            `if [ -d ${config.dir} ]; then rm -rf ${config.dir}/work ${config.dir}/work.new; rm -f ${config.dir}/ubuntu-base-*.tar.gz ${config.dir}/node-v*.tar.xz; rmdir ${config.dir}; fi`,
            "echo cleaned",
          ].join("\n"),
        ),
      );
    default:
      console.error(
        "usage: remote.mjs build | inventory | clean | conformance | run <x11|wayland> <scenario>",
      );
      return 2;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.exitCode = admin(process.argv[2], process.argv.slice(3));
