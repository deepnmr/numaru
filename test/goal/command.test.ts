import { expect, test } from "bun:test";
import { goal } from "../../src/goal/index.ts";
import { waiting } from "../../src/core/waiting.ts";
import { createFake } from "../support/fake-api.ts";

test("goal shows, persists pause, resumes, and confirms clear with a screen", async () => {
  const f = createFake(waiting, goal);
  try {
    await f.run("goal");
    expect(f.notes.at(-1)?.message).toBe("No goal.");
    await f.call("goal_set", { objective: "Objective" });
    await f.run("goal", "pause");
    await f.fire("agent_settled", { aborted: false });
    expect(f.sent).toHaveLength(0);
    expect(await f.systemPrompt()).toContain("paused");
    await f.run("goal", "resume");
    await f.fire("agent_settled", { aborted: false });
    expect(f.sent).toHaveLength(1);
    f.hasUI = true;
    await f.run("goal", "clear");
    expect(await f.systemPrompt()).toContain("Objective");
    f.answers.confirm = true;
    await f.run("goal", "clear");
    expect(await f.systemPrompt()).not.toContain("## Goal");
    await f.call("goal_set", { objective: "Another" });
    f.hasUI = false;
    await f.run("goal", "clear");
    expect(f.notes.at(-1)?.message).toContain("no screen");
  } finally {
    f.dispose();
  }
});
