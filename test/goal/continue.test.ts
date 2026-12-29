import { expect, test } from "bun:test";
import { goal } from "../../src/goal/index.ts";
import { waiting } from "../../src/core/waiting.ts";
import { todo } from "../../src/todo/index.ts";
import type { WaitingService } from "../../src/services.ts";
import { createFake } from "../support/fake-api.ts";

test("goal owns one nudge, includes todos, waits, and pauses after idle turns", async () => {
  const f = createFake(waiting, todo, goal);
  try {
    await f.call("goal_set", { objective: "Finish" });
    await f.call("todo", { op: "append", items: ["Check output"] });
    let pending = 1;
    f.shared.service<WaitingService>("waiting").register("test", () => pending);
    await f.fire("before_agent_start", { systemPrompt: "base" });
    await f.fire("tool_result", {
      toolName: "read",
      toolCallId: "x",
      content: [],
      isError: false,
    });
    await f.fire("agent_settled", { aborted: false });
    expect(f.sent).toHaveLength(0);
    pending = 0;
    await f.fire("agent_settled", { aborted: false });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]?.type).toBe("numaru:goal-continue");
    expect(f.sent[0]?.text).toContain("Check output");
    expect(f.sent[0]?.text).toContain("not the user");
    expect(f.sent[0]?.text).toContain("goal_update with state complete");
    for (let n = 0; n < 5; n++) {
      await f.fire("before_agent_start", { systemPrompt: "base" });
      await f.fire("agent_settled", { aborted: false });
    }
    expect(f.sent).toHaveLength(3);
    expect(f.notes.filter((n) => n.type === "warning")).toHaveLength(1);
    await f.fire("input", { text: "Continue" });
    await f.fire("agent_settled", { aborted: false });
    expect(f.sent).toHaveLength(4);
  } finally {
    f.dispose();
  }
});
