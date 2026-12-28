import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async (world) => {
  mkdirSync(world.agentDir(), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        default: "allow",
        rules: [{ tool: "web_fetch", action: "deny" }],
      },
    }),
    { mode: 0o600 },
  );
  world.script([
    {
      match: "deny fetch",
      toolCalls: [
        { name: "web_fetch", arguments: { url: "https://example.com/" } },
      ],
    },
  ]);
  const run = await world.ask("deny fetch");
  check(run.code === 0, run.stderr);
  check(
    /denied|deny|permission/i.test(run.answer) &&
      !run.answer.includes("Web fetch failed:"),
    `engine did not deny: ${run.answer}`,
  );
  check(
    JSON.stringify(
      world.modelLog().filter((row) => row.kind === "request"),
    ).includes("web_search"),
    "web_search missing from model tools",
  );
};
