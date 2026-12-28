import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";
import { project } from "./lsp-real-server.mjs";

export default async function afterEdit(world) {
  project(world);
  writeFileSync(join(world.work, "main.ts"), "export const count: number = 1;\n");
  writeFileSync(join(world.work, "other.ts"), "export {};\n");
  const edit = (oldText, newText) => ({ name: "edit", arguments: { path: "main.ts", edits: [{ oldText, newText }] } });
  world.script([
    { match: "break", times: 1, toolCalls: [{ name: "read", arguments: { path: "main.ts" } }] },
    { onTool: "^read$", times: 1, toolCalls: [edit("= 1", "= 'one'")] },
    { onTool: "^edit$", times: 1, toolCalls: [edit("= 'one'", "= 2")] },
  ]);
  const run = await world.ask("break and repair");
  check(run.code === 0, `engine exit ${run.code}: ${run.stderr.slice(-500)}`);
  const results = world
    .modelLog()
    .filter((record) => record.kind === "request")
    .flatMap((record) => record.toolResults ?? [])
    .filter((result) => result.toolName === "edit")
    .map((result) => result.text);
  const broken = results.find((text) => text.includes("The language server reports errors in main.ts"));
  check(broken?.includes("main.ts:1:14 Type 'string' is not assignable to type 'number'."), `errors after the first edit: ${JSON.stringify(results)}`);
  check(results.some((text) => !text.includes("language server")), `nothing after the repair: ${JSON.stringify(results)}`);
}
