import { expect, test } from "bun:test";
import { goal } from "../../src/goal/index.ts";
import { todo } from "../../src/todo/index.ts";
import { createFake, text } from "../support/fake-api.ts";

test("strict goal tools persist one objective, require blocked reason, and enforce open todos", async () => {
  const f = createFake(todo, goal);
  try {
    for (const name of ["goal_set", "goal_update"])
      expect(f.tools.get(name)?.parameters.additionalProperties).toBe(false);
    expect((await f.call("goal_set", { objective: "" })).isError).toBe(true);
    expect(
      (await f.call("goal_set", { objective: "x".repeat(4001) })).isError,
    ).toBe(true);
    expect((await f.call("goal_update", { state: "complete" })).isError).toBe(
      true,
    );
    await f.call("goal_set", { objective: "Ship it" });
    expect(f.entries.at(-1)?.type).toBe("numaru:goal");
    expect((await f.call("goal_set", { objective: "Another" })).isError).toBe(
      true,
    );
    expect((await f.call("goal_update", { state: "blocked" })).isError).toBe(
      true,
    );
    await f.call("todo", {
      op: "init",
      phases: [{ phase: "Work", items: ["verify"] }],
    });
    const refused = await f.call("goal_update", { state: "complete" });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("verify");
    await f.call("todo", { op: "done", item: "verify" });
    expect(
      (await f.call("goal_update", { state: "complete" })).isError,
    ).toBeFalsy();
    await f.call("goal_set", { objective: "Next" });
    expect(
      text(
        await f.call("goal_update", {
          state: "blocked",
          reason: "Missing input",
        }),
      ),
    ).toContain("blocked");
  } finally {
    f.dispose();
  }
});
