import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { check, equal } from "../lib.mjs";
import { bundle, install, privateWrite } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  const root = join(world.home, ".numaru");
  const names = [
    "agent/settings.json",
    "agent/sessions/kept.jsonl",
    "memory/global/kept.md",
  ];
  for (const name of names)
    privateWrite(
      join(root, name),
      name === "agent/settings.json" ? '{"theme":"dark"}' : "retained",
    );
  const hashes = () =>
    names.map((name) =>
      createHash("sha256")
        .update(readFileSync(join(root, name)))
        .digest("hex"),
    );
  const before = hashes();
  const next = await bundle(world, "0.1.1");
  const upgraded = await world.nmr(["upgrade", "--from", next, "--allow-unsigned"]);
  check(upgraded.code === 0, upgraded.stderr);
  const version = await world.nmr(["--version"]);
  check(
    version.code === 0 && version.stdout.includes("0.1.1"),
    version.stdout + version.stderr,
  );
  equal(hashes(), before, "upgrade changed data hashes");
}
