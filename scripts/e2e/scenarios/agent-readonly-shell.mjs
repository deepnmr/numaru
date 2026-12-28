import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function readonlyShell(world) {
  writeFileSync(join(world.work, "needle.txt"), "found-it\n");
  world.script([
    { match: "^readonly child$", toolCalls: [{ name: "bash", arguments: { command: "grep -rn found needle.txt | head -5" } }] },
    { match: "^parent$", toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "readonly child", agent: "explore" }] } }] },
    { onTool: "^(bash|task)$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  check(run.answer.includes("found-it"), run.answer);
}
