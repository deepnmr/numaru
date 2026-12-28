import { afterEach, expect, test } from "bun:test";
import { waiting } from "../../src/core/waiting.ts";
import type { TodoService } from "../../src/services.ts";
import { todo } from "../../src/todo/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

test("status follows changes, current work and session start; empty lists clear it", async () => {
  fake = createFake(waiting, todo);
  const service = fake.shared.service<TodoService>("todo");
  await fake.fire("session_start", { reason: "startup" });
  expect(fake.status.has("todo")).toBe(false);
  service.init([{ phase: "Work", items: ["one", "two"] }]);
  expect(fake.status.get("todo")).toBe("0/2");
  service.set("two", "doing");
  expect(fake.status.get("todo")).toBe("0/2 two");
  service.set("one", "done");
  expect(fake.status.get("todo")).toBe("1/2 two");
  fake.status.clear();
  await fake.fire("session_start", { reason: "resume" });
  expect(fake.status.get("todo")).toBe("1/2 two");
  service.init([]);
  expect(fake.status.has("todo")).toBe(false);
});

test("Todo prompt renders only open entries of the branch, never chat history", async () => {
  fake = createFake(waiting, todo);
  const service = fake.shared.service<TodoService>("todo");
  expect(await fake.systemPrompt()).toBe("BASE");
  service.init([{ phase: "Work", items: ["one", "two", "three", "four"] }]);
  service.set("one", "done");
  service.set("two", "dropped");
  service.set("three", "doing");
  const prompt = await fake.systemPrompt();
  expect(prompt).toContain("## Todo");
  expect(prompt).toContain("[doing] Work: three");
  expect(prompt).toContain("[open] Work: four");
  expect(prompt).not.toContain("Work: one");
  expect(prompt).not.toContain("Work: two");
  fake.entries = [];
  expect(await fake.systemPrompt()).toBe("BASE");
});
