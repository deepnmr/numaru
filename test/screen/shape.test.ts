import { expect, test } from "bun:test";
import { parameters, parse } from "../../src/screen/schema.ts";
test("one closed shape; no authority or batches", () => {
  expect(parameters.additionalProperties).toBe(false);
  for (const action of [
    "run",
    "clipboard",
    "resume",
    "approve",
    "batch",
    "eval",
  ])
    expect(parse({ action, args: {} })).toBeUndefined();
  for (const key of [
    "path",
    "platform",
    "executable",
    "permit",
    "code",
    "alwaysAllow",
    "actions",
  ])
    expect(parse({ action: "status", args: { [key]: "x" } })).toBeUndefined();
  expect(
    parse({
      action: "wait",
      args: {
        name: "n",
        win: "w",
        state: "present",
        role: "r",
        timeoutMs: 120001,
      },
    }),
  ).toBeUndefined();
});
