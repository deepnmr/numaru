import { afterEach, expect, test } from "bun:test";
import { memory } from "../../src/memory/index.ts";
import type { MemoryService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

test("empty memory adds nothing; visible names and descriptions have save/read guidance", async () => {
  fake = createFake(memory);
  expect(await fake.systemPrompt()).toBe("BASE");
  fake.dispose();
  fake = createFake(memory);
  const service = fake.shared.service<MemoryService>("memory");
  service.save({
    name: "old-note",
    description: "Old description",
    body: "private body text",
    scope: "global",
  });
  service.save({
    name: "new-note",
    description: "New description",
    body: "body",
  });
  const prompt = await fake.systemPrompt();
  expect(prompt).toContain("## Memory\n");
  expect(prompt).toContain("new-note - New description");
  expect(prompt).toContain("old-note - Old description");
  expect(prompt.indexOf("new-note -")).toBeLessThan(
    prompt.indexOf("old-note -"),
  );
  expect(prompt).toContain("Save durable facts");
  expect(prompt).toContain(
    "Read the full note with the memory tool before relying on it.",
  );
  expect(prompt).not.toContain("private body text");
});

test("default budget includes newest notes and an exact omission count", async () => {
  fake = createFake(memory);
  const service = fake.shared.service<MemoryService>("memory");
  for (let i = 0; i < 30; i++)
    service.save({
      name: `note-${String(i).padStart(2, "0")}`,
      description: "description ".repeat(15),
      body: "body",
    });
  const prompt = (await fake.systemPrompt()).split("## Memory\n")[1]!;
  expect(prompt.length + "## Memory\n".length).toBeLessThanOrEqual(2000);
  expect(prompt).toContain("note-29 -");
  expect(prompt).not.toContain("note-00 -");
  const included = (prompt.match(/note-\d+ -/g) ?? []).length;
  expect(prompt).toContain(`${30 - included} notes left out.`);
  fake.setSettings("memory", { promptBudget: 200 });
  expect(
    (await fake.systemPrompt()).split("## Memory\n")[1]!.length + 10,
  ).toBeLessThanOrEqual(200);
  fake.setSettings("memory", { promptBudget: 20000 });
  expect(await fake.systemPrompt()).not.toContain("left out");
});
