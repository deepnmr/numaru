import { expect, test } from "bun:test";
import { goal } from "../../src/goal/index.ts";
import { createFake } from "../support/fake-api.ts";

test("prompt follows the last branch entry rather than a cached goal", async () => {
  const f = createFake(goal);
  try {
    expect(await f.systemPrompt()).not.toContain("## Goal");
    await f.call("goal_set", { objective: "Persistent objective" });
    const saved = structuredClone(f.entries);
    f.entries.length = 0;
    expect(await f.systemPrompt()).not.toContain("Persistent objective");
    f.entries.push(...saved);
    expect(await f.systemPrompt()).toContain("Persistent objective");
    expect(await f.systemPrompt()).toContain("goal_update");
    await f.call("goal_update", { state: "blocked", reason: "Unavailable" });
    expect(await f.systemPrompt()).not.toContain("## Goal");
  } finally {
    f.dispose();
  }
});
