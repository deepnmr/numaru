#!/usr/bin/env node
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, relative, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { untar, verifyBundle } from "./archive.mjs";

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
function directory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}
function put(path, data, executable = false) {
  directory(dirname(path));
  writeFileSync(path, data, { mode: 0o600 });
  chmodSync(path, executable ? 0o700 : 0o600);
}

export async function activate(installRoot, version, engineBin) {
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))
    throw new Error("Invalid release version");
  // Rollback can supply an aliased HOME independently of installTarball.
  const root = join(realpathSync(dirname(installRoot)), basename(installRoot));
  const release = join(root, "releases", version);
  const libexec = join(root, "libexec");
  directory(libexec);
  execFileSync(
    engineBin,
    ["layer", "link", join(release, "layer"), "--bin-dir", libexec, "--force"],
    { env: { ...process.env, HOME: dirname(root) }, stdio: "pipe" },
  );
  chmodSync(join(libexec, "nmr"), 0o700);
  const template = readFileSync(join(release, "admin/nmr"), "utf8");
  put(
    join(root, "bin/nmr"),
    template.replace(/@(?:NODE|ROOT|ENTRY)@/g, (token) =>
      quote(
        token === "@NODE@"
          ? process.execPath
          : token === "@ROOT@"
            ? root
            : join(release, "admin/entry.ts"),
      ),
    ),
    true,
  );
  put(join(root, "current-version"), version + "\n");
  put(join(root, "engine-bin"), engineBin + "\n");
}

/**
 * The engine an upgrade should run with: undefined when the bundle brings another version of the engine numaru installed
 * itself, so that it gets installed. An engine the user chose, and one that is on disk already, is kept.
 */
export function engineForUpgrade(tarball, root, current) {
  const own = join(root, "engine", ".mitdol");
  if (!resolve(current).startsWith(own + sep)) return current;
  const archive = [...verifyBundle(readFileSync(tarball)).files].find(
    ([name]) => name.startsWith("engine/") && name.endsWith(".tgz"),
  );
  if (!archive) return current;
  const { version } = JSON.parse(
    untar(archive[1]).get("package/package.json").toString(),
  );
  return existsSync(join(own, "releases", version)) ? current : undefined;
}

export async function installTarball(tarball, home, engineBin) {
  // Read once: validation and extraction consume the same bytes.
  const bundle = verifyBundle(readFileSync(tarball));
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(bundle.version))
    throw new Error("Invalid release version");
  if (
    !engineBin &&
    ![...bundle.files.keys()].some(
      (name) => name.startsWith("engine/") && name.endsWith(".tgz"),
    )
  )
    throw new Error(
      "An engine is needed: use --engine-bin or a bundle with an engine.",
    );
  // Resolve HOME aliases (such as macOS /var), not links below HOME.
  const selectedHome = resolve(home);
  mkdirSync(selectedHome, { recursive: true, mode: 0o700 });
  const canonicalHome = realpathSync(selectedHome);
  const root = join(canonicalHome, ".numaru");
  const prior = existsSync(join(root, "current-version"))
    ? readFileSync(join(root, "current-version"), "utf8").trim()
    : undefined;
  if (existsSync(join(root, "releases", bundle.version)))
    throw new Error(`Release already installed: ${bundle.version}`);
  directory(root);
  for (const name of ["releases", "staging", "agent"])
    directory(join(root, name));
  const stage = mkdtempSync(join(root, "staging", "release-"));
  chmodSync(stage, 0o700);
  try {
    for (const [name, data] of bundle.files) {
      const path = resolve(stage, name);
      const rel = relative(stage, path);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`))
        throw new Error("Unsafe bundle file path");
      let parent = dirname(path);
      const parents = [];
      while (parent !== stage) {
        parents.push(parent);
        parent = dirname(parent);
      }
      for (const dir of parents.reverse()) directory(dir);
      put(path, data);
    }
    put(
      join(stage, "MANIFEST.json"),
      JSON.stringify(bundle.manifest, null, 2) + "\n",
    );
    if (!engineBin) {
      const archive = [...bundle.files].find(
        ([name]) => name.startsWith("engine/") && name.endsWith(".tgz"),
      );
      const engineStage = mkdtempSync(join(tmpdir(), "numaru-engine-"));
      try {
        // The engine archive is kept intact for its own installer to verify.
        const engineArchive = join(stage, archive[0]);
        const engineFiles = untar(readFileSync(engineArchive));
        const names = [...engineFiles.keys()];
        if (
          names.some(
            (name) =>
              !name.startsWith("package/") || name.split("/").includes(".."),
          )
        )
          throw new Error("Unsafe engine archive path");
        for (const [name, bytes] of engineFiles)
          put(join(engineStage, name), bytes);
        const engineHome = join(root, "engine");
        directory(engineHome);
        const { installEngine } = await import(
          pathToFileURL(join(stage, "engine/install.mjs")).href
        );
        engineBin = await installEngine(engineStage, engineArchive, engineHome);
        // Which archive this engine came from: a later package with the same engine number is compared with it.
        const record = join(engineHome, "installed.json");
        const known = existsSync(record)
          ? JSON.parse(readFileSync(record, "utf8"))
          : {};
        known[
          JSON.parse(engineFiles.get("package/package.json").toString()).version
        ] = createHash("sha256")
          .update(readFileSync(engineArchive))
          .digest("hex");
        put(record, JSON.stringify(known, null, 2) + "\n");
      } finally {
        rmSync(engineStage, { recursive: true, force: true });
      }
    }
    engineBin = resolve(engineBin);
    execFileSync(engineBin, ["--version"], {
      stdio: "pipe",
      env: { ...process.env, HOME: canonicalHome },
    });
    const release = join(root, "releases", bundle.version);
    const { installPreset } = await import(
      pathToFileURL(join(stage, "layer/src/guard/preset.ts")).href
    );
    installPreset({ agentDir: join(root, "agent") });
    renameSync(stage, release);
    try {
      await activate(root, bundle.version, engineBin);
    } catch (error) {
      rmSync(release, { recursive: true, force: true });
      throw error;
    }
    if (prior && prior !== bundle.version)
      put(join(root, "previous-version"), prior + "\n");
    return { root, version: bundle.version };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const { values } = parseArgs({
      options: {
        tarball: { type: "string" },
        home: { type: "string" },
        "engine-bin": { type: "string" },
      },
    });
    if (!values.tarball || !values.home)
      throw new Error(
        "Usage: install.mjs --tarball <tgz> --home <HOME> [--engine-bin <path>]",
      );
    const installed = await installTarball(
      values.tarball,
      values.home,
      values["engine-bin"],
    );
    console.log(join(installed.root, "bin/nmr"));
    console.log(
      `Add ${join(installed.root, "bin")} to PATH yourself; shell profiles were not changed.`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
