import { expect, test } from "bun:test";
import { goal } from "../../src/goal/index.ts";
import { todo } from "../../src/todo/index.ts";
import { waiting } from "../../src/core/waiting.ts";
import { createFake } from "../support/fake-api.ts";

test("abort latches both continuations until input", async () => {
  for (const modules of [
    [waiting, todo],
    [waiting, todo, goal],
  ]) {
    const f = createFake(...modules);
    try {
      await f.call("todo", { op: "append", items: ["Work"] });
      if (f.tools.has("goal_set"))
        await f.call("goal_set", { objective: "Finish work" });
      await f.fire("agent_settled", { aborted: true });
      await f.fire("agent_settled", { aborted: false });
      expect(f.sent).toHaveLength(0);
      await f.fire("input", { text: "Go" });
      await f.fire("agent_settled", { aborted: false });
      expect(f.sent).toHaveLength(1);
    } finally {
      f.dispose();
    }
  }
});
