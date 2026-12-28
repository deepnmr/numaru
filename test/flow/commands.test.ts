import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { records } from "../../src/flow/index.ts";
import { renderPlan, loadPlan } from "../../src/flow/plan.ts";
import { fixture, plan } from "./support.ts";
test("plan work and verify use delegate todo and criterion verdicts", async () => {
  const { fake, calls, phases } = fixture([
    "facts",
    renderPlan(plan),
    "APPROVE",
    "PASS 1\nPASS 2",
  ]);
  try {
    await fake.run("plan", "example");
    expect(loadPlan(fake.home, "example").plan.status).toBe("reviewed");
    expect(
      readFileSync(
        join(fake.home, ".numaru/plans/example.research.md"),
        "utf8",
      ),
    ).toBe("facts");
    await fake.run("work", "example");
    expect(phases[0]).toEqual({ phase: "Example", items: plan.steps });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.options).toEqual({ triggerTurn: true });
    for (const criterion of [1, 2])
      expect(
        (
          await fake.call("evidence", {
            plan: "example",
            criterion,
            kind: "note",
            text: "observed result",
          })
        ).isError,
      ).not.toBe(true);
    await fake.run("verify", "example");
    expect(calls.at(-1)?.agent).toBe("review");
    expect(loadPlan(fake.home, "example").plan.status).toBe("done");
    expect(
      records(fake.home, "example")
        .slice(-2)
        .map((r) => r.text),
    ).toEqual(["PASS 1", "PASS 2"]);
  } finally {
    fake.dispose();
  }
});
