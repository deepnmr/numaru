import { afterEach, expect, test } from "bun:test";
import { waiting } from "../../src/core/waiting.ts";
import type { TodoService, WaitingService } from "../../src/services.ts";
import { todo } from "../../src/todo/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
const settle = (aborted = false) => fake.fire("agent_settled", { aborted });
function setup(): TodoService {
  fake = createFake(waiting, todo);
  const service = fake.shared.service<TodoService>("todo");
  service.init([{ phase: "Work", items: ["one", "two"] }]);
  return service;
}

test("one trigger message per settled run, with open items, none after completion", async () => {
  const service = setup();
  service.set("one", "doing");
  await settle();
  expect(fake.sent).toHaveLength(1);
  expect(fake.sent[0]).toMatchObject({
    type: "numaru:todo-continue",
    options: { triggerTurn: true },
  });
  expect(fake.sent[0]?.text).toContain("t1: one");
  expect(fake.sent[0]?.text).toContain("t2: two");
  service.set("one", "done");
  service.set("two", "dropped");
  await settle();
  expect(fake.sent).toHaveLength(1);
});

test("abort, disabled continuation and pending work each prevent a nudge", async () => {
  setup();
  await settle(true);
  expect(fake.sent).toHaveLength(0);
  await settle();
  expect(fake.sent).toHaveLength(0);
  await fake.fire("input", { text: "continue" });
  fake.setSettings("todo", { continue: false });
  await settle();
  expect(fake.sent).toHaveLength(0);
  fake.setSettings("todo", { continue: true });
  let pending = 1;
  fake.shared
    .service<WaitingService>("waiting")
    .register("test", () => pending);
  await settle();
  expect(fake.sent).toHaveLength(0);
  pending = 0;
  await settle();
  expect(fake.sent).toHaveLength(1);
});

test("default cap is three; notify once; progress and user input reset the cap", async () => {
  const service = setup();
  for (let i = 0; i < 6; i++) await settle();
  expect(fake.sent).toHaveLength(3);
  expect(fake.notes).toHaveLength(1);
  service.set("one", "done");
  await settle();
  expect(fake.sent).toHaveLength(4);
  for (let i = 0; i < 4; i++) await settle();
  expect(fake.sent).toHaveLength(6);
  expect(fake.notes).toHaveLength(2);
  await fake.fire("input", { text: "continue" });
  await settle();
  expect(fake.sent).toHaveLength(7);
});

test("settings cap and any list change restart continuation", async () => {
  const service = setup();
  fake.setSettings("todo", { maxNudges: 2 });
  for (let i = 0; i < 4; i++) await settle();
  expect(fake.sent).toHaveLength(2);
  service.append(["three"]);
  await settle();
  expect(fake.sent).toHaveLength(3);
});
