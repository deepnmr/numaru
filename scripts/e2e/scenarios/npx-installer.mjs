import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, engineBin, exec, repoRoot, launcherName } from "../lib.mjs";
import { bundle } from "../admin-world.mjs";

/** The folder npx would unpack: the install command beside one bundle. */
async function npmPackage(world, version, named = version) {
  const tarball = await bundle(world, version);
  const dir = join(world.root, "npm-" + named);
  mkdirSync(dir);
  for (const [from, to] of [
    ["npm/numaru.mjs", "numaru.mjs"],
    ["scripts/install/install.mjs", "install.mjs"],
    ["scripts/install/release-keys.mjs", "release-keys.mjs"],
    ["scripts/install/archive.mjs", "archive.mjs"],
  ])
    copyFileSync(join(repoRoot, from), join(dir, to));
  copyFileSync(tarball, join(dir, `numaru-${named}.tgz`));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ type: "module", config: { engine: "0.0.0" } }),
  );
  return (extra = []) =>
    exec(
      process.execPath,
      [join(dir, "numaru.mjs"), "--home", world.home, "--allow-unsigned", ...extra],
      { cwd: world.work, env: world.env(), timeoutMs: 120000 },
    );
}

export default async function scenario(world) {
  const engine = ["--engine-bin", engineBin()];
  const first = await npmPackage(world, "0.1.0");
  const next = await npmPackage(world, "0.1.1");
  const current = () =>
    readFileSync(join(world.home, ".numaru/current-version"), "utf8").trim();
  const installed = await first(engine);
  check(installed.code === 0, "first install: " + installed.stderr);
  world.nmrPath = join(world.home, ".numaru", "bin", launcherName("nmr"));
  equal(current(), "0.1.0", "first install version");
  const again = await first(engine);
  check(
    again.code === 0 && again.stdout.includes("already installed"),
    "second run of the same package: " + again.stdout + again.stderr,
  );
  // The update the notice names: the newer package over the older installation.
  const updated = await next(engine);
  check(updated.code === 0, "update: " + updated.stderr);
  equal(current(), "0.1.1", "version after the update");
  check((await world.nmr(["rollback"])).code === 0, "rollback failed");
  equal(current(), "0.1.0", "version after rollback");
  // After a rollback the newer release is still on disk; the same command must make it current again.
  const forward = await next(engine);
  check(forward.code === 0, "update after a rollback: " + forward.stderr);
  check(
    !forward.stdout.includes("already installed"),
    "a release that is not the current one was reported as installed",
  );
  equal(current(), "0.1.1", "version after updating again");
  check(
    (await world.nmr(["--version"])).stdout.includes("0.1.1"),
    "nmr does not run the updated version",
  );
  check((await world.nmr(["rollback"])).code === 0, "rollback after it failed");
  equal(current(), "0.1.0", "version after the second rollback");
  // The name of the bundle is not signed: a package that calls an older bundle a newer one is refused.
  const lying = await (await npmPackage(world, "0.0.9", "0.1.5"))(engine);
  check(
    lying.code !== 0 && lying.stderr.includes("holds numaru 0.0.9"),
    "a bundle that holds another version than its name was taken: " + lying.stdout + lying.stderr,
  );
  equal(current(), "0.1.0", "version after the package whose bundle lies");
  check(!existsSync(join(world.home, ".numaru/releases/0.0.9")), "the bundle that lied was installed");
}
