import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { DelegateService } from "../../src/services.ts";

test("cancel promptly settles and suppresses background result delivery", async () => {
  const fake = fixture(),
    started = gate<void>();
  try {
    fake.childScript = (_options, signal) =>
      new Promise<string>((resolve) => {
        signal.addEventListener("abort", () => resolve("cancelled"), {
          once: true,
        });
        started.resolve();
      });
    const service = fake.shared.service<DelegateService>("delegate");
    const id = service.start({ prompt: "wait" });
    await started.promise;
    const start = performance.now();
    expect((await fake.call("task_cancel", { id })).isError).not.toBe(true);
    expect(service.status(id)?.state).toBe("cancelled");
    expect(performance.now() - start).toBeLessThan(2000);
    await fake.jobs[0]?.job.result();
    expect(fake.sent).toHaveLength(0);
  } finally {
    fake.dispose();
  }
});
