import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseSkill } from "../../src/skills/index.ts";

test("all bundled procedures have portable metadata and substantial bodies", () => {
  const folder = fileURLToPath(new URL("../../skills/", import.meta.url));
  const names = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  expect(names.length).toBeGreaterThanOrEqual(5);
  for (const name of [
    "plan-work",
    "verify-work",
    "debugging",
    "large-research",
    "code-review",
    "handoff",
  ])
    expect(names).toContain(name);
  for (const name of names) {
    const content = readFileSync(join(folder, name, "SKILL.md"), "utf8");
    const skill = parseSkill(content);
    expect(skill.name).toBe(name);
    expect(skill.description.length).toBeGreaterThanOrEqual(20);
    expect(skill.description.length).toBeLessThanOrEqual(200);
    expect(content.split("\n").length).toBeGreaterThanOrEqual(40);
    expect(content.split("\n").length).toBeLessThanOrEqual(120);
    expect(skill.body.length).toBeGreaterThan(700);
  }
});
