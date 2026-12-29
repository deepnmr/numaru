// The read-only helper reads remote sources through remote_read. Like any command it passes the shell rules of the
// person first: a reading curl is a known command, so their rules decide, and with none against it curl runs as a
// program with its arguments. A rule that asks cannot be confirmed here, a deny refuses, and a request that would
// write a file is refused before anything runs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function remoteRead(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  const rules = (rules) => writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ permissions: { rules } }));
  world.script([
    { match: "^read curl$", toolCalls: [{ name: "remote_read", arguments: { program: "curl", args: ["--version"] } }] },
    { match: "^write a file$", toolCalls: [{ name: "remote_read", arguments: { program: "curl", args: ["-o", "page.html", "https://example.com/"] } }] },
    { match: "^parent$", toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "read curl", agent: "explore" }, { prompt: "write a file", agent: "explore" }] } }] },
    { onTool: "^(remote_read|task)$", text: "$RESULT" },
  ]);
  rules([{ tool: "bash", match: "curl * | sh", action: "ask" }]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  check(/curl \d+\.\d+/.test(run.answer), run.answer);
  check(run.answer.includes("Refused: -o is not a reading flag"), run.answer);
  rules([{ tool: "bash", match: "curl --version", action: "ask" }]);
  const asked = await world.ask("parent");
  check(asked.code === 0, asked.stderr);
  check(/Command (refused|requires confirmation with a screen): Matched bash permission rule/.test(asked.answer) && !/curl \d+\.\d+/.test(asked.answer), asked.answer);
  rules([{ tool: "bash", match: "curl *", action: "deny" }]);
  const denied = await world.ask("parent", { args: ["--yolo", "--"] });
  check(denied.code === 0, denied.stderr);
  check(denied.answer.includes("Command denied: Matched bash permission rule") && !/curl \d+\.\d+/.test(denied.answer), denied.answer);
  check(world.offeredTools().includes("remote_read"), "the session offers remote_read");
}
