import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { instructions } from "../../src/instructions/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

const fakes: Fake[] = [];
afterEach(() => {
  for (const fake of fakes.splice(0)) fake.dispose();
});
function setup() {
  const fake = createFake(instructions);
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  fakes.push(fake);
  const folder = join(fake.home, ".numaru", "rules");
  mkdirSync(folder, { recursive: true });
  return { fake, folder };
}
test("rules are sorted, named, read fresh, and non-markdown files ignored", async () => {
  const { fake, folder } = setup();
  writeFileSync(join(folder, "b.md"), "SECOND");
  writeFileSync(join(folder, "a.md"), "FIRST");
  writeFileSync(join(folder, "ignored.txt"), "IGNORED");
  const prompt = await fake.systemPrompt();
  expect(prompt).toContain(
    "## Project rules\n### a.md\nFIRST\n\n### b.md\nSECOND",
  );
  expect(prompt).not.toContain("IGNORED");
  writeFileSync(join(folder, "a.md"), "FRESH");
  expect(await fake.systemPrompt()).toContain("FRESH");
  expect(await fake.systemPrompt()).not.toContain("FIRST");
});
test("project rules require explicit user settings trust", async () => {
  const { fake, folder } = setup();
  writeFileSync(join(folder, "local.md"), "LOCAL_RULE_MARKER");
  fake.api.settings.set({ trustedWorkspaces: [] });
  expect(await fake.systemPrompt()).not.toContain("LOCAL_RULE_MARKER");
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  expect(await fake.systemPrompt()).toContain("LOCAL_RULE_MARKER");
});
test("default and configured budgets cap rules and name every cut or omitted file", async () => {
  const { fake, folder } = setup();
  writeFileSync(join(folder, "a.md"), "A".repeat(700));
  writeFileSync(join(folder, "b.md"), "B".repeat(9000));
  writeFileSync(join(folder, "c.md"), "LAST");
  for (const budget of [8000, 1000]) {
    fake.setSettings("instructions", { rulesBudget: budget });
    const rules = (await fake.systemPrompt()).split("## Project rules\n")[1]!;
    expect(rules.length).toBeLessThanOrEqual(budget);
    expect(rules).toContain("### a.md");
    expect(rules).toContain("Cut or left out: b.md, c.md");
    expect(rules).not.toContain("LAST");
  }
});
test("rules folder linked outside the project is ignored with a diagnostic", async () => {
  const fake = createFake(instructions);
  const outside = createFake();
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  fakes.push(fake, outside);
  mkdirSync(join(fake.home, ".numaru"), { recursive: true });
  writeFileSync(join(outside.home, "evil.md"), "OUTSIDE");
  symlinkSync(outside.home, join(fake.home, ".numaru", "rules"));
  expect(await fake.systemPrompt()).not.toContain("OUTSIDE");
  expect(
    fake.emitted.some(
      (event) =>
        event.name === "instructions_rules_ignored" &&
        JSON.stringify(event.data).includes("outside"),
    ),
  ).toBe(true);
});
