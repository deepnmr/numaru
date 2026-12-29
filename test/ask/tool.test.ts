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
test("a question for approval needs an answer even when the call says otherwise", async () => {
  fake = createFake(ask);
  const options = [{ label: "Yes" }, { label: "No" }];
  const gated = [
    ...["Approval", " AUTHORIZE ", "authorise", "승인", "권한"].map((header) => ({ question: "Go on?", header, options })),
    { question: "Go on?", options: [{ label: "Change it" }, { label: "Approve the plan" }] },
    { question: "Go on?", header: "Plan", options: [{ label: "authorise" }, { label: "No" }] },
  ];
  for (const question of gated)
    for (const required of [undefined, false]) {
      const result = await fake.call("ask", { questions: [q, question], ...(required === undefined ? {} : { required }) });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("Do not take the action");
      expect(result.details).toMatchObject({ gated: true });
    }
  expect((await fake.call("ask", { questions: [gated[0]!], required: true })).details).not.toHaveProperty("gated");
  for (const question of [
    { question: "Approve?", header: "Pre-approval", options },
    { question: "Go on?", header: "승인자", options },
    { question: "Go on?", options: [{ label: "Approved list" }, { label: "Do not approve" }] },
  ])
    expect((await fake.call("ask", { questions: [question] })).isError).toBeFalsy();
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
