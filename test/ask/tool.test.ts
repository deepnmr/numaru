import { afterEach, expect, test } from "bun:test";
import { ask } from "../../src/ask/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
const q = {
  question: "Choose a color",
  options: [{ label: "Blue", description: "Cool" }, { label: "Red" }],
};
test("one to four questions return selections and free text", async () => {
  fake = createFake(ask);
  fake.hasUI = true;
  fake.answers.select = (_title, options) => options[0];
  const result = await fake.call("ask", { questions: [q, q, q, q] });
  expect(result.isError).toBeUndefined();
  expect(text(result).match(/Blue/g)).toHaveLength(4);
  fake.answers.select = () => "Type my own answer";
  fake.answers.input = "Green";
  expect(text(await fake.call("ask", { questions: [q] }))).toContain("Green");
  expect(
    text(await fake.call("ask", { questions: [{ question: "Name?" }] })),
  ).toContain("Green");
});
test("multiple selection repeats until Done and honors free-text setting", async () => {
  fake = createFake(ask);
  fake.hasUI = true;
  let count = 0;
  fake.answers.select = (_title, options) => {
    expect(options).not.toContain("Type my own answer");
    return count++ === 0 ? options[0] : "Done";
  };
  expect(
    text(
      await fake.call("ask", {
        questions: [{ ...q, multiSelect: true, allowFreeText: false }],
      }),
    ),
  ).toContain("Blue");
});
test("headless returns no answer within one second; required forbids dependent action", async () => {
  fake = createFake(ask);
  const start = performance.now();
  expect(text(await fake.call("ask", { questions: [q] }))).toContain(
    "No answer. Take the safe default and say what you chose.",
  );
  expect(performance.now() - start).toBeLessThan(1000);
  const required = await fake.call("ask", { questions: [q], required: true });
  expect(required.isError).toBe(true);
  expect(text(required)).toContain("Do not take the action");
});
test("dismissed select, dismissed input, and empty multi-selection count as no answer", async () => {
  fake = createFake(ask);
  fake.hasUI = true;
  expect(
    (await fake.call("ask", { questions: [q], required: true })).isError,
  ).toBe(true);
  fake.answers.select = () => "Type my own answer";
  expect(text(await fake.call("ask", { questions: [q] }))).toContain(
    "No answer",
  );
  fake.answers.select = () => "Done";
  expect(
    (
      await fake.call("ask", {
        questions: [{ ...q, multiSelect: true }],
        required: true,
      })
    ).isError,
  ).toBe(true);
});
test("flat strict schema and execute both enforce question and option bounds", async () => {
  fake = createFake(ask);
  const schema = fake.tools.get("ask")!.parameters;
  expect(schema.additionalProperties).toBe(false);
  for (const key of ["oneOf", "anyOf", "allOf", "not"])
    expect(schema[key]).toBeUndefined();
  const properties = schema.properties as Record<
    string,
    {
      minItems: number;
      maxItems: number;
      items: {
        properties: { options: { minItems: number; maxItems: number } };
      };
    }
  >;
  expect(properties.questions!.minItems).toBe(1);
  expect(properties.questions!.maxItems).toBe(4);
  expect(properties.questions!.items.properties.options.minItems).toBe(2);
  expect(properties.questions!.items.properties.options.maxItems).toBe(6);
  for (const questions of [
    [],
    [q, q, q, q, q],
    [{ ...q, options: [{ label: "Only" }] }],
    [{ ...q, options: Array.from({ length: 7 }, () => ({ label: "Many" })) }],
    [{ question: "" }],
  ])
    expect((await fake.call("ask", { questions })).isError).toBe(true);
});
