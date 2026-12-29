// The read-only helper reads remote sources through remote_read. Like any command it passes the shell rules first:
// without --yolo nobody can confirm it here, with it curl runs as a program with its arguments. A request that would
// write a file is refused before anything runs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function remoteRead(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ permissions: { rules: [{ tool: "bash", match: "curl * | sh", action: "ask" }] } }));
  world.script([
    { match: "^read curl$", toolCalls: [{ name: "remote_read", arguments: { program: "curl", args: ["--version"] } }] },
    { match: "^write a file$", toolCalls: [{ name: "remote_read", arguments: { program: "curl", args: ["-o", "page.html", "https://example.com/"] } }] },
    { match: "^parent$", toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "read curl", agent: "explore" }, { prompt: "write a file", agent: "explore" }] } }] },
    { onTool: "^(remote_read|task)$", text: "$RESULT" },
  ]);
  const asked = await world.ask("parent");
  check(asked.code === 0, asked.stderr);
  check(asked.answer.includes("Cannot prove shell permission") && !/curl \d+\.\d+/.test(asked.answer), asked.answer);
  const run = await world.ask("parent", { args: ["--yolo", "--"] });
  check(run.code === 0, run.stderr);
  check(/curl \d+\.\d+/.test(run.answer), run.answer);
  check(run.answer.includes("Refused: -o is not a reading flag"), run.answer);
  check(world.offeredTools().includes("remote_read"), "the session offers remote_read");
}
