import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec } from "../lib.mjs";
import { bundle, install } from "../admin-world.mjs";

/** nmr upgrade takes the bundle with the installer it was installed with, reads it once, and does not go back. */
export default async function scenario(world) {
  // With the engine numaru installed itself, an upgrade looks into the bundle for an engine before it installs it.
  await install(world, { version: "0.1.0", bundled: true });
  const root = join(world.home, ".numaru");
  const current = () => readFileSync(join(root, "current-version"), "utf8").trim();

  // A file beside the checked release must not stand in for its installer.
  const planted = join(root, "releases", "0.1.0", "scripts", "install", "install.mjs");
  const mark = join(world.root, "planted-ran");
  mkdirSync(join(planted, ".."), { recursive: true });
  writeFileSync(planted, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, "ran");\nthrow new Error("planted installer");\n`);
  const next = await bundle(world, "0.1.1");
  const upgraded = await world.nmr(["upgrade", "--from", next, "--allow-unsigned"]);
  check(!existsSync(mark), "nmr upgrade ran a file that lies beside the installed release");
  check(upgraded.code === 0, `upgrade: ${upgraded.stdout}${upgraded.stderr}`);
  equal(current(), "0.1.1", "version after the upgrade");

  // A bundle that can be read only once, as from <(curl ...).
  const piped = await bundle(world, "0.1.2");
  const fromPipe = await exec("sh", ["-c", 'cat "$1" | "$2" upgrade --from /dev/stdin --allow-unsigned', "sh", piped, world.nmrPath], { cwd: world.work, env: world.env() });
  check(fromPipe.code === 0, `upgrade from a pipe: ${fromPipe.stdout}${fromPipe.stderr}`);
  equal(current(), "0.1.2", "version after the upgrade from a pipe");

  const older = await bundle(world, "0.0.9");
  const back = await world.nmr(["upgrade", "--from", older, "--allow-unsigned"]);
  check(back.code !== 0 && back.stderr.includes("older than the current 0.1.2"), `an older bundle was taken as an upgrade: ${back.stdout}${back.stderr}`);
  equal(current(), "0.1.2", "version after the older bundle");
  check(!existsSync(join(root, "releases", "0.0.9")), "the older release was left on disk");
  check((await world.nmr(["--version"])).stdout.includes("0.1.2"), "nmr does not run the current version");
}
