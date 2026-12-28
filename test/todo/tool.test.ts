import { afterEach, expect, test } from "bun:test";
import { waiting } from "../../src/core/waiting.ts";
import type { TodoService } from "../../src/services.ts";
import { todo } from "../../src/todo/index.ts";
import { createFake, type Fake, text } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

test("all operations persist exactly one snapshot and show ids, states and totals", async () => {
  fake = createFake(waiting, todo);
  const call = (op: string, args = {}) => fake.call("todo", { op, ...args });
  expect(
    text(
      await call("init", {
        phases: [{ phase: "Build", items: ["first", "second"] }],
      }),
    ),
  ).toContain("0/2 done/total");
  await call("append", { items: ["third"], phase: "Check" });
  await call("start", { item: "t1" });
  await call("start", { item: "second" });
  expect(
    fake.shared
      .service<TodoService>("todo")
      .list()
      .map((item) => item.state),
  ).toEqual(["open", "doing", "open"]);
  await call("done", { item: "t2" });
  await call("drop", { item: "third" });
  const result = text(await call("view"));
  expect(result).toContain("t2 [done] Build: second");
  expect(result).toContain("t3 [dropped] Check: third");
  expect(result).toContain("1/3 done/total");
  expect(fake.entries).toHaveLength(6);
  expect(fake.entries.every((entry) => entry.type === "numaru:todo")).toBe(
    true,
  );
  expect((await call("done", { item: "missing" })).isError).toBe(true);
  expect(text(await call("drop", { item: "missing" }))).toContain(
    "Unknown todo item: missing",
  );
  expect(fake.entries).toHaveLength(6);
  await call("init", { phases: [{ phase: "New", items: ["replacement"] }] });
  expect(fake.shared.service<TodoService>("todo").list()).toHaveLength(1);
});

test("service reads the current branch and session on every access, without exposing snapshots", () => {
  fake = createFake(waiting, todo);
  const service = fake.shared.service<TodoService>("todo");
  service.init([{ phase: "One", items: ["original"] }]);
  const original = structuredClone(fake.entries);
  service.set("t1", "done");
  fake.entries = original;
  expect(service.open().map((item) => item.text)).toEqual(["original"]);
  service.list()[0]!.text = "mutated";
  expect(service.list()[0]?.text).toBe("original");
  const second = createFake(waiting, todo);
  try {
    second.entries = structuredClone(fake.entries);
    expect(second.shared.service<TodoService>("todo").list()).toEqual(
      service.list(),
    );
  } finally {
    second.dispose();
  }
  fake.entries = [];
  expect(service.list()).toEqual([]);
});

test("schema and service bound the list and item texts", async () => {
  fake = createFake(waiting, todo);
  const service = fake.shared.service<TodoService>("todo");
  expect(fake.tools.size).toBe(1);
  const schema = fake.tools.get("todo")!.parameters;
  expect(schema.additionalProperties).toBe(false);
  expect(JSON.stringify(schema)).toContain('"maxItems":200');
  expect(JSON.stringify(schema)).toContain('"maxLength":300');
  expect(() => service.append([""])).toThrow();
  expect(() => service.append(["x".repeat(301)])).toThrow();
  service.append(Array.from({ length: 200 }, (_, index) => `item ${index}`));
  expect(
    (await fake.call("todo", { op: "append", items: ["overflow"] })).isError,
  ).toBe(true);
  expect(service.list()).toHaveLength(200);
  expect(fake.entries).toHaveLength(1);
});

test("an operation without the argument it needs is an error result and changes nothing", async () => {
  fake = createFake(waiting, todo);
  for (const args of [
    { op: "init" },
    { op: "append" },
    { op: "start" },
    { op: "done", item: "" },
    { op: "drop" },
  ]) {
    const result = await fake.call("todo", args);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("needs");
  }
  expect(fake.entries).toEqual([]);
});

test("the tool schema has no top-level combinators, which some model providers reject", () => {
  fake = createFake(waiting, todo);
  const schema = fake.tools.get("todo")?.parameters ?? {};
  expect(
    Object.keys(schema).filter((key) =>
      ["oneOf", "anyOf", "allOf", "not"].includes(key),
    ),
  ).toEqual([]);
});
