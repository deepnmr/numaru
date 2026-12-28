import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture } from "./support.ts";

test("Delegation prompt lists agents, added agents, categories and guidance", async () => {
  const fake = fixture();
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  try {
    const dir = join(fake.home, ".numaru", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "custom.md"),
      "---\nname: custom\ndescription: Custom investigation.\ncategory: default\ntools: []\nreadOnly: true\n---\nInspect.",
    );
    const prompt = await fake.systemPrompt();
    for (const text of [
      "## Delegation",
      "worker:",
      "explore:",
      "plan:",
      "review:",
      "custom: Custom investigation.",
      "default:",
      "independent",
      "disjoint files",
    ])
      expect(prompt).toContain(text);
  } finally {
    fake.dispose();
  }
});
