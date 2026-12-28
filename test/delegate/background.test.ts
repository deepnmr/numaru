import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { WaitingService } from "../../src/services.ts";

test("background returns immediately and job delivers exactly once", async () => {
  const fake = fixture();
  const done = gate<string>();
  try {
    fake.childScript = () => done.promise;
    const start = performance.now();
    const result = await fake.call("task", {
      tasks: [{ prompt: "wait" }],
      background: true,
    });
    expect(performance.now() - start).toBeLessThan(500);
    expect(result.details).toMatchObject({ ids: [expect.any(String)] });
    expect(fake.shared.service<WaitingService>("waiting").pending().total).toBe(
      1,
    );
    done.resolve("complete");
    await fake.jobs[0]?.job.result();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]?.text).toContain("complete");
    expect(fake.shared.service<WaitingService>("waiting").pending().total).toBe(
      0,
    );
  } finally {
    done.resolve("");
    fake.dispose();
  }
});
