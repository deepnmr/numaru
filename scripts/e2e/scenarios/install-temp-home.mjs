import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { check, engineBin, exec, repoRoot } from "../lib.mjs";
import { install } from "../admin-world.mjs";
export default async function scenario(world) {
  const before = readdirSync(world.home);
  const tarball = await install(world, {
    bundled: Boolean(process.env.NUMARU_ENGINE_TGZ),
  });
  const run = await world.nmr(["--version"]);
  check(
    run.code === 0 && run.stdout.includes("0.1.0"),
    `version: ${run.stdout}${run.stderr}`,
  );
  check(
    readdirSync(world.home).every(
      (name) => before.includes(name) || name === ".numaru",
    ),
    "installer wrote outside .numaru",
  );
  for (const name of [".profile", ".bashrc", ".zshrc"])
    check(
      !existsSync(join(world.home, name)),
      `shell profile written: ${name}`,
    );

  const alias = join(world.root, "alias");
  symlinkSync(world.home, alias, "dir");
  const installAt = (home) =>
    exec(
      process.execPath,
      [
        "scripts/install/install.mjs",
        "--tarball",
        tarball,
        "--home",
        home,
        "--engine-bin",
        engineBin(),
      ],
      { cwd: repoRoot, env: world.env() },
    );
  const fresh = join(alias, "fresh");
  const created = await installAt(fresh);
  check(created.code === 0, `install under alias: ${created.stderr}`);
  check(
    created.stdout.startsWith(join(realpathSync(fresh), ".numaru/bin/nmr")),
    "launcher path still contains HOME alias",
  );

  const linked = join(alias, "linked");
  const target = join(world.root, "target");
  mkdirSync(linked);
  mkdirSync(target);
  symlinkSync(target, join(linked, ".numaru"), "dir");
  const rejected = await installAt(linked);
  check(
    rejected.code !== 0 && rejected.stderr.includes("symbolic links"),
    `expected rejection of link inside HOME: ${rejected.stderr}`,
  );
  check(
    !existsSync(join(target, "bin/nmr")),
    "launcher installed through link",
  );
}
