// A write that replaces a whole file is judged with every comment it holds, also the ones the file had before, as the
// original comment checker does; the advice names them by line and lets case 1 keep them. An edit is judged by what it adds.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function scenario(world) {
  const old = "// The parser reads one line at a time.\nexport const a = 1;\n";
  writeFileSync(join(world.work, "a.ts"), old);
  world.script([
    { match: "^rewrite it", times: 1, toolCalls: [{ name: "read", arguments: { path: "a.ts" } }] },
    { onTool: "read", times: 1, toolCalls: [{ name: "write", arguments: { path: "a.ts", content: old.replace("1", "2") } }] },
    { onTool: "write", times: 1, toolCalls: [{ name: "edit", arguments: { path: "a.ts", edits: [{ oldText: "a = 2", newText: "a = 3" }] } }] },
    { onTool: "edit", text: "finished" },
  ]);
  world.settings({ kibitzer: { enabled: false } });
  const run = await world.ask("rewrite it");
  equal(run.code, 0, `exit: ${run.stderr.slice(-300)}`);
  const results = world.modelLog().flatMap((row) => row.toolResults ?? []);
  const text = (name) => results.find((result) => result.toolName === name)?.text ?? "";
  check(text("write").includes("a.ts has new comments") && text("write").includes("- line 1: // The parser reads one line at a time."), `the write is told: ${text("write")}`);
  check(text("write").includes("1. It was there before this change: leave it."), "case 1 is offered");
  check(!text("edit").includes("numaru comment check"), `the edit is quiet: ${text("edit")}`);
}
