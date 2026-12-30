import {
  existsSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  mkdirSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { exec, engineBin, launcherName, repoRoot, check } from "./lib.mjs";

export const fixture = {
  providers: {
    opencodex: {
      baseUrl: "http://127.0.0.1:8000/v1",
      api: "openai-completions",
      apiKey: "opencodex",
      models: [
        {
          id: "fixture-chat",
          name: "Fixture Chat",
          reasoning: false,
          input: ["text"],
          contextWindow: 32768,
          maxTokens: 4096,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    },
  },
};
export async function bundle(world, version = "0.1.0", bundled = false) {
  const args = ["scripts/pack.mjs", "--out", world.root, "--version", version];
  if (bundled) {
    const candidate =
      process.env.NUMARU_ENGINE_TGZ ??
      resolve(
        dirname(engineBin()),
        "../../../../releases",
        `mitdol-${"0.1.0"}.tgz`,
      );
    check(
      existsSync(candidate),
      "set NUMARU_ENGINE_TGZ to the bundled engine archive",
    );
    args.push("--with-engine", candidate);
  }
  const packed = await exec(process.execPath, args, {
    cwd: repoRoot,
    env: world.env(),
    timeoutMs: 120000,
  });
  check(packed.code === 0, `pack: ${packed.stderr}`);
  return packed.stdout.trim();
}
export function fakeOcx(world, failing = false) {
  const calls = join(world.root, "ocx-calls");
  const path = join(world.bin, "ocx");
  writeFileSync(
    path,
    `#!/bin/sh\nprintf 'call\\n' >> '${calls}'\n${failing ? "exit 1" : `printf '%s\\n' '${JSON.stringify(fixture)}'`}\n`,
    { mode: 0o700 },
  );
  chmodSync(path, 0o700);
  world.extraEnv.PATH = `${world.bin}:${process.env.PATH}`;
  return () =>
    existsSync(calls)
      ? readFileSync(calls, "utf8").trim().split("\n").length
      : 0;
}
export async function install(
  world,
  { version = "0.1.0", bundled = false } = {},
) {
  const tarball = await bundle(world, version, bundled);
  const args = [
    "scripts/install/install.mjs",
    "--tarball",
    tarball,
    "--home",
    world.home,
    "--allow-unsigned",
  ];
  if (!bundled) args.push("--engine-bin", engineBin());
  const result = await exec(process.execPath, args, {
    cwd: repoRoot,
    env: world.env(),
    timeoutMs: 120000,
  });
  check(result.code === 0, `install: ${result.stdout}${result.stderr}`);
  world.nmrPath = join(world.home, ".numaru", "bin", launcherName("nmr"));
  return tarball;
}
export const privateWrite = (path, text) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, text, { mode: 0o600 });
  chmodSync(path, 0o600);
};
export const mode = (path) => statSync(path).mode & 0o777;

// This helper also remains a runnable scenario when the runner uses --all.
export default async function adminWorld(world) {
  await install(world);
}
