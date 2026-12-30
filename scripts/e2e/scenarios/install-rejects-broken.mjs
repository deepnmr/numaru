import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, engineBin, repoRoot } from "../lib.mjs";
import { tar, untar } from "../../install/archive.mjs";
import { bundle, install } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  const next = await bundle(world, "0.1.1");
  const original = untar(readFileSync(next));
  const pointer = join(world.home, ".numaru/current-version");
  const before = readFileSync(pointer, "utf8");
  for (const attack of ["tamper", "manifest", "escape"]) {
    const files = new Map(original);
    if (attack === "tamper")
      files.set("numaru-0.1.1/LICENSE", Buffer.from("changed"));
    if (attack === "manifest") files.delete("numaru-0.1.1/MANIFEST.json");
    if (attack === "escape")
      files.set("numaru-0.1.1/../escaped", Buffer.from("escaped"));
    const broken = join(world.root, `${attack}.tgz`);
    writeFileSync(broken, tar(files));
    const run = await exec(
      process.execPath,
      [
        "scripts/install/install.mjs",
        "--tarball",
        broken,
        "--home",
        world.home,
        "--engine-bin",
        engineBin(),
        "--allow-unsigned",
      ],
      { cwd: repoRoot, env: world.env() },
    );
    check(run.code !== 0, `${attack} accepted`);
    equal(readFileSync(pointer, "utf8"), before, `${attack} changed release`);
  }
}
