import { expect, test } from "bun:test";
import { cpSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { skills } from "../../src/skills/index.ts";
import { createFake } from "../support/fake-api.ts";

const names = ["ulw", "ultrawork", "ulw-plan", "ulw-execute", "ulw-loop", "ulw-research", "mass-ulw"];

test("ULW commands dispatch the selected portable procedure and user request", async () => {
  const fake = createFake(skills);
  try {
    mkdirSync(join(fake.home, "skills"));
    for (const name of names) {
      cpSync(fileURLToPath(new URL(`../../skills/${name}`, import.meta.url)), join(fake.home, "skills", name), { recursive: true });
      await fake.run(name, 'inspect "this" request');
      const sent = fake.sent.at(-1)!;
      expect(sent.kind).toBe("user");
      expect(sent.text).toContain("## Numaru runtime contract");
      expect(sent.text).toContain(JSON.stringify('inspect "this" request'));
      expect(sent.text).toContain(join(fake.home, "skills", name, "SKILL.md"));
      expect(sent.text).not.toContain("/Users/example");
    }
    expect(fake.sent).toHaveLength(names.length);
  } finally { fake.dispose(); }
});

test("missing ULW procedures and empty requests never start an agent run", async () => {
  const fake = createFake(skills);
  try {
    await fake.run("ulw", "test");
    expect(fake.notes.at(-1)?.message).toContain("unavailable");
    cpSync(fileURLToPath(new URL("../../skills/ulw", import.meta.url)), join(fake.home, "skills/ulw"), { recursive: true });
    await fake.run("ulw", "  ");
    expect(fake.notes.at(-1)?.message).toContain("Usage:");
    expect(fake.sent).toHaveLength(0);
  } finally { fake.dispose(); }
});
