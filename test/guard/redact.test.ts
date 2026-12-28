import { afterEach, beforeEach, expect, test } from "bun:test";
import { guard, type GuardWithDiagnostics } from "../../src/guard/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

const values = [
  [
    "-----BEGIN " + "PRIVATE KEY-----",
    "sample",
    "-----END " + "PRIVATE KEY-----",
  ].join("\n"),
  "AKIA" + "A".repeat(16),
  "ghp_" + "B".repeat(36),
  "sk-" + "C".repeat(28),
  "xoxb-" + "D".repeat(19),
  "Bearer " + "E".repeat(29),
];
let fake: Fake;
let service: GuardWithDiagnostics;
beforeEach(() => {
  fake = createFake(guard);
  service = fake.shared.service<GuardWithDiagnostics>("guard");
});
afterEach(() => fake.dispose());
function fire(texts: string[]) {
  return fake.fire("tool_result", {
    toolName: "bash",
    toolCallId: "1",
    isError: true,
    content: texts.map((text) => ({ type: "text", text })),
  });
}
test("the service and result hook mask six shapes and append one total", async () => {
  for (const value of values) {
    expect(service.holdsSecret(value)).toBe(true);
    expect(service.redact(value).masked).toBe(1);
  }
  const result = (await fire(values)).find((r) => r?.content)?.content;
  expect(result?.length).toBe(6);
  for (const value of values)
    expect(JSON.stringify(result)).not.toContain(value);
  expect(result?.[0]?.text).toBe("[masked:private-key]");
  expect(result?.at(-1)?.text).toBe(
    "[masked:bearer-token]\n[numaru: masked 6 secret-shaped value(s)]",
  );
  expect(service.holdsSecret("hello")).toBe(false);
  expect((await fire(["hello"])).every((r) => r === undefined)).toBe(true);
});
test("bad patterns are named, the rest still work, and disabling the hook keeps explicit detection available", async () => {
  fake.setSettings("guard", { extraPatterns: ["ticket-[0-9]+", "["] });
  expect(service.problems().map((p) => p.key)).toEqual([
    "guard.extraPatterns[1]",
  ]);
  expect(service.redact("ticket-90 ticket-91")).toEqual({
    text: "[masked:custom] [masked:custom]",
    masked: 2,
  });
  expect(
    (await fire(["ticket-90"])).find((r) => r?.content)?.content?.[0]?.text,
  ).toBe("[masked:custom]\n[numaru: masked 1 secret-shaped value(s)]");
  fake.setSettings("guard", { redact: false });
  expect(
    (await fire([...values, "ticket-90"])).every((r) => r === undefined),
  ).toBe(true);
  expect(service.holdsSecret("ticket-90")).toBe(true);
});
