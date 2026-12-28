import { expect, test } from "bun:test";
import { waiting } from "../../src/core/waiting.ts";
import { goal } from "../../src/goal/index.ts";
import { createFake } from "../support/fake-api.ts";

test("successful tool calls cannot reset the automatic turn budget", async () => {
  const fake = createFake(waiting, goal);
  try {
    fake.setSettings("goal", { maxAutoTurns: 2 });
    await fake.call("goal_set", { objective: "Finish work" });
    for (let turn = 0; turn < 5; turn++) {
      await fake.fire("before_agent_start", { systemPrompt: "BASE" });
      await fake.fire("tool_result", {
        toolName: "read",
        toolCallId: String(turn),
        content: [],
        isError: false,
      });
      await fake.fire("agent_settled", { aborted: false });
    }
    expect(fake.sent).toHaveLength(2);
    await fake.fire("input", { text: "Continue" });
    await fake.fire("agent_settled", { aborted: false });
    expect(fake.sent).toHaveLength(3);
  } finally {
    fake.dispose();
  }
});
