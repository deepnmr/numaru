import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { bundle, install } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  const next = await bundle(world, "0.1.1");
  check(
    (await world.nmr(["upgrade", "--from", next, "--allow-unsigned"])).code === 0,
    "upgrade failed",
  );
  const alias = join(world.root, "home-alias");
  symlinkSync(world.home, alias, "dir");
  const rollback = await world.nmr(["rollback"], { env: { HOME: alias } });
  check(rollback.code === 0, `rollback failed: ${rollback.stderr}`);
  check(
    (await world.nmr(["--version"])).stdout.includes("0.1.0"),
    "wrong rollback version",
  );
  const path = join(world.home, ".numaru/current-version");
  const before = readFileSync(path, "utf8");
  check(
    (await world.nmr(["rollback"])).code !== 0,
    "second rollback succeeded",
  );
  equal(readFileSync(path, "utf8"), before, "second rollback changed pointer");
}
