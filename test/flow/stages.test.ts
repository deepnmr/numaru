import { expect, test } from "bun:test";
import { createFake } from "../support/fake-api.ts";
import { flow, records } from "../../src/flow/index.ts";
import { loadPlan, renderPlan } from "../../src/flow/plan.ts";
import { fixture, plan } from "./support.ts";
test("research plan review are ordered and rejected plan cannot start", async () => {
  const { fake, calls } = fixture([
    "private research marker",
    "bad",
    renderPlan(plan),
    "REJECT: steps need improvement",
  ]);
  try {
    await fake.run("plan", "example");
    expect(calls.map((c) => c.agent)).toEqual([
      "explore",
      "plan",
      "plan",
      "review",
    ]);
    expect(calls[2]?.prompt).toContain("Missing or empty");
    expect(calls[3]?.prompt).not.toContain("private research marker");
    expect(calls[3]?.prompt).not.toContain(plan.goal);
    expect(records(fake.home, "example").map((r) => r.criterion)).toEqual([
      "research",
      "plan",
      "review",
    ]);
    expect(loadPlan(fake.home, "example").plan.status).toBe("rejected");
    await fake.run("work", "example");
    expect(fake.sent).toHaveLength(0);
    expect(fake.notes.at(-1)?.message).toContain("rejected");
  } finally {
    fake.dispose();
  }
});
test("missing delegate produces a clear message", async () => {
  const fake = createFake(flow);
  try {
    await fake.run("plan", "request");
    expect(fake.notes.at(-1)?.message).toContain("delegate");
  } finally {
    fake.dispose();
  }
});
