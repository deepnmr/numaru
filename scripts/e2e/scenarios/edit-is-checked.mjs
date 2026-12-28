// After an edit the real engine hands the model the result with what the formatter did and with the advice about new
// comments; the guard and the engine's own result stay in place. A file without a formatter and without comments is quiet.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function scenario(world) {
  writeFileSync(join(world.bin, "gofmt"), '#!/bin/sh\nprintf "package a\\n\\n// Added a retry\\nvar x = 1\\n" > "$2"\n');
  chmodSync(join(world.bin, "gofmt"), 0o755);
  world.extraEnv.PATH = `${world.bin}:${process.env.PATH}`;
  writeFileSync(join(world.work, "go.mod"), "module a\n");
  writeFileSync(join(world.work, "a.go"), "package a\nvar x = 0\n");
  world.script([
    { match: "^change it", times: 1, toolCalls: [{ name: "read", arguments: { path: "a.go" } }] },
    { onTool: "read", times: 1, toolCalls: [{ name: "edit", arguments: { path: "a.go", edits: [{ oldText: "var x = 0", newText: "// Added a retry\nvar x = 1" }] } }] },
    { onTool: "edit", times: 1, toolCalls: [{ name: "write", arguments: { path: "b.txt", content: "// text" } }] },
    { onTool: "write", text: "finished" },
  ]);
  const run = await world.ask("change it");
  equal(run.code, 0, `exit: ${run.stderr.slice(-300)}`);
  const results = world.modelLog().flatMap((row) => row.toolResults ?? []);
  const text = (name) => results.find((result) => result.toolName === name)?.text ?? "";
  check(!results.some((result) => result.isError), `no call failed: ${JSON.stringify(results).slice(0, 600)}`);
  check(text("edit").includes("numaru formatted a.go with gofmt (+1/-0 lines)"), `the formatter is told: ${text("edit")}`);
  check(text("edit").includes("a.go has new comments") && text("edit").includes("[about the change] // Added a retry"), "the comment is told");
  check(text("edit").indexOf("numaru") > 0, "the engine's own result comes first");
  equal(readFileSync(join(world.work, "a.go"), "utf8"), "package a\n\n// Added a retry\nvar x = 1\n", "the formatted file");
  check(!text("write").includes("numaru"), "a text file is left alone");
}
