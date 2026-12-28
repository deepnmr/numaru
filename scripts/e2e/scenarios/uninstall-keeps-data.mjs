import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, repoRoot } from "../lib.mjs";
import { install, privateWrite } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  const root = join(world.home, ".numaru");
  const names = [
    "agent/settings.json",
    "agent/sessions/kept.jsonl",
    "memory/global/kept.md",
  ];
  for (const name of names) privateWrite(join(root, name), "retained");
  const docs = readFileSync(join(repoRoot, "docs/INSTALL.md"), "utf8");
  const commands = [...docs.matchAll(/```sh\n([\s\S]*?)```/g)]
    .map((match) => match[1])
    .find((text) => text.startsWith("rm -rf"));
  check(commands, "uninstall command block missing");
  const run = await exec("sh", ["-c", commands], {
    cwd: world.home,
    env: world.env(),
  });
  check(run.code === 0, run.stderr);
  for (const name of names)
    equal(
      readFileSync(join(root, name), "utf8"),
      "retained",
      `uninstall changed ${name}`,
    );
  check(!existsSync(world.nmrPath), "launcher remains");
}
