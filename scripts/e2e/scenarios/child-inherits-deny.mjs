import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function (world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        rules: [{ tool: "bash", match: "printf forbidden", action: "deny" }],
      },
    }),
  );
  world.script([
    {
      match: "^denied child$",
      toolCalls: [{ name: "bash", arguments: { command: "printf forbidden" } }],
    },
    {
      match: "^parent$",
      toolCalls: [
        { name: "task", arguments: { tasks: [{ prompt: "denied child" }] } },
      ],
    },
    { onTool: "^task$", text: "$RESULT" },
  ]);
  const run = await world.ask("parent");
  check(run.code === 0, run.stderr);
  const denied = world
    .modelLog()
    .flatMap((entry) => entry.toolResults ?? [])
    .find((result) => result.toolName === "bash");
  check(
    denied?.isError && denied.text.includes("deny"),
    JSON.stringify(denied),
  );
}
