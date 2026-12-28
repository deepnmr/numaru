import { afterEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { waiting } from "../../src/core/waiting.ts";
import { features, publishedServices } from "../../src/features.ts";
import type {
  DelegateService,
  GoalService,
  MemoryService,
  SessionModelService,
  SessionsService,
  TodoService,
} from "../../src/services.ts";
import { publishedApi } from "../../src/shared.ts";
import { upper } from "../../src/upper/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

test("published API provides sessions and model with layer version", async () => {
  fake = createFake(waiting, upper);
  const api = publishedApi(fake.shared, publishedServices, "0.1.0");
  expect(api.apiVersion).toBe("0.1.0");
  expect((api.sessions as SessionsService).list()).toEqual([]);
  const model = api.sessionModel as SessionModelService;
  fake.models.push({ provider: "fake", id: "second" });
  await model.set({ provider: "fake", id: "second" });
  expect(model.current()).toEqual({ provider: "fake", id: "second" });
  await expect(
    model.set({ provider: "missing", id: "unknown" }),
  ).rejects.toThrow("Unknown model");
  expect(model.current()).toEqual({ provider: "fake", id: "second" });
  expect(model.list()).toHaveLength(2);
  expect(features.findIndex((feature) => feature.name === "upper")).toBe(
    features.findIndex((feature) => feature.name === "admin") - 1,
  );
});

test("the fake exposes each integrated service to the upper layer", async () => {
  const names = [
    "waiting",
    "models",
    "todo",
    "memory",
    "goal",
    "delegate",
    "upper",
  ];
  fake = createFake(
    ...features.filter((feature) => names.includes(feature.name)),
  );
  const api = publishedApi(fake.shared, publishedServices, "0.1.0");
  const todo = api.todo as TodoService;
  const added = todo.append(["probe done"]);
  expect(added).toHaveLength(1);
  todo.set(added[0]!.id, "done");
  expect((api.goal as GoalService).current()).toBeUndefined();
  const memory = api.memory as MemoryService;
  memory.save({
    name: "upper-probe",
    description: "Probe",
    body: "probe marker",
  });
  expect(memory.search("marker")).toHaveLength(1);
  fake.api.layer.dir = fileURLToPath(new URL("../../", import.meta.url));
  const outcomes = await (api.delegate as DelegateService).run([
    { prompt: "tiny probe" },
  ]);
  expect(outcomes[0]?.state).toBe("completed");
  expect(outcomes[0]?.text).toContain("tiny probe");
  expect((api.sessions as SessionsService).list()).toEqual([]);
  expect((api.sessionModel as SessionModelService).current()).toEqual(
    fake.model,
  );
});
