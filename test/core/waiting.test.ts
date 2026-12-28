import { afterEach, expect, test } from "bun:test";
import { waiting } from "../../src/core/waiting.ts";
import type { WaitingService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

test("counters add up and only non-zero ones are named", () => {
  fake = createFake(waiting);
  const service = fake.shared.service<WaitingService>("waiting");
  expect(service.pending()).toEqual({ total: 0, by: {} });
  let tasks = 2;
  service.register("tasks", () => tasks);
  service.register("watches", () => 0);
  service.register("odd", () => -3.7);
  expect(service.pending()).toEqual({ total: 2, by: { tasks: 2 } });
  tasks = 0;
  expect(service.pending()).toEqual({ total: 0, by: {} });
  expect(() => service.register("tasks", () => 1)).toThrow(
    "already registered",
  );
});

test("feature settings sections overlay stored values on defaults", () => {
  fake = createFake({
    name: "demo",
    settings: { schema: { type: "object" }, defaults: { limit: 4, name: "x" } },
    setup() {},
  });
  expect(fake.shared.settings<{ limit: number; name: string }>("demo")).toEqual(
    { limit: 4, name: "x" },
  );
  fake.setSettings("demo", { limit: 9 });
  expect(fake.shared.settings<{ limit: number; name: string }>("demo")).toEqual(
    { limit: 9, name: "x" },
  );
  expect(fake.shared.settings<object>("unknown")).toEqual({});
});
