import { expect, test } from "bun:test";
import { features } from "../../src/features.ts";
import { baseInstructions } from "../../src/instructions/index.ts";
import { createFake } from "../support/fake-api.ts";

test("all features append at most 6000 characters in an empty session", async () => {
  const fake = createFake(...features);
  try {
    const prompt = await fake.systemPrompt("");
    expect(prompt).toContain("Working with numaru");
    expect(prompt).toContain("nmr");
    expect(prompt.length).toBeLessThanOrEqual(6000);
    expect(baseInstructions.length).toBeLessThanOrEqual(1800);
    expect(baseInstructions.split("\n").length).toBeGreaterThanOrEqual(6);
    expect(baseInstructions.split("\n").length).toBeLessThanOrEqual(10);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
