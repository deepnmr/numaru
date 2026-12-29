import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc, entries } from "./goal-continues.mjs";

export default async function goalAfterCompact(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "settings.json"),
    JSON.stringify({
      compaction: { keepRecentTokens: 100, reserveTokens: 100 },
    }),
  );
  world.script([
    {
      match: "prepare compact",
      times: 1,
      toolCalls: [
        {
          name: "goal_set",
          arguments: { objective: "Durable compact objective" },
        },
        {
          name: "todo",
          arguments: { op: "append", items: ["Durable compact todo"] },
        },
      ],
    },
    { onTool: "goal_set", text: "Saved." },
    { text: "Idle." },
  ]);
  world.settings({ goal: { maxIdleTurns: 1 } });
  const client = await rpc(world);
  try {
    const done = client.wait((e) => e.type === "agent_settled");
    await client.send("prompt", { message: "prepare compact" });
    await done;
    await client.send("prompt", { message: "/goal pause" });
    for (let n = 0; n < 3; n++) {
      const turn = client.wait((e) => e.type === "agent_settled");
      await client.send("prompt", {
        message: `History ${n}: ${"context evidence ".repeat(1500)}`,
      });
      await turn;
      await client.send("prompt", { message: "/goal pause" });
    }
    await client.send("compact", { customInstructions: "Summarize briefly." });
    check(
      entries(world).some((e) => e.type === "compaction"),
      "real engine wrote compaction entry",
    );
    const offset = world.modelLog().length;
    const next = client.wait((e) => e.type === "agent_settled");
    await client.send("prompt", { message: "check compact objective" });
    await next;
    const prompt =
      world
        .modelLog()
        .slice(offset)
        // The extraction of facts may run beside the turn, with a prompt of its own.
        .find((e) => e.kind === "system" && !e.systemPrompt.startsWith("You pick lasting facts"))?.systemPrompt ?? "";
    check(
      prompt.includes("Durable compact objective"),
      "goal survives compaction",
    );
    check(prompt.includes("Durable compact todo"), "todo survives compaction");
    equal(world.sessionFiles().length, 1, "same session after compaction");
  } finally {
    await client.close();
  }
}
