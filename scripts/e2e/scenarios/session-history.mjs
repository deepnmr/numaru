import { appendFileSync, readFileSync } from "node:fs";
import { check, equal } from "../lib.mjs";

export default async function scenario(world) {
  equal(
    (await world.ask("history-marker-one")).code,
    0,
    "first earlier session",
  );
  equal(
    (await world.ask("history-marker-two")).code,
    0,
    "second earlier session",
  );
  const earlier = world.sessionFiles()[0];
  const id = JSON.parse(readFileSync(earlier, "utf8").split("\n")[0]).id;
  const secret = `sk-${"s".repeat(30)}`;
  appendFileSync(
    earlier,
    `${JSON.stringify({ type: "message", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: `planted-history-marker ${secret}` }] } })}\n`,
  );
  world.script([
    {
      match: "^history-inspect$",
      toolCalls: [{ name: "session_history", arguments: { op: "list" } }],
      times: 1,
    },
    {
      onTool: "session_history",
      toolCalls: [
        {
          name: "session_history",
          arguments: { op: "search", query: "planted-history-marker" },
        },
      ],
      times: 1,
    },
    {
      onTool: "session_history",
      toolCalls: [
        {
          name: "session_history",
          arguments: { op: "read", session: id, from: 0, limit: 10 },
        },
      ],
      times: 1,
    },
    { onTool: "session_history", text: "$RESULT" },
  ]);
  const result = await world.ask("history-inspect");
  equal(result.code, 0, "third history session");
  const executions = result.events.filter(
    (event) =>
      event.type === "tool_execution_end" &&
      event.toolName === "session_history",
  );
  equal(executions.length, 3, "list search read called");
  check(
    executions.every((event) => !event.isError),
    "history operations succeed",
  );
  const output = JSON.stringify(executions);
  check(output.includes("planted-history-marker"), "marker found and read");
  check(output.includes("masked:provider-key"), "planted secret masked");
  check(!output.includes(secret), "raw secret absent");
}
