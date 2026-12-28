import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { DelegateService } from "../../src/services.ts";

test("output reads running output, final text and unknown errors", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    const id = fake.shared
      .service<DelegateService>("delegate")
      .start({ prompt: "work" });
    await started.promise;
    const child = fake.children[0];
    if (child) child.output = () => "partial";
    expect((await fake.call("task_output", { id })).details).toMatchObject({
      state: "running",
      text: "partial",
    });
    done.resolve("final");
    await fake.jobs[0]?.job.result();
    expect((await fake.call("task_output", { id })).details).toMatchObject({
      state: "completed",
      text: "final",
    });
    expect((await fake.call("task_output", { id: "unknown" })).isError).toBe(
      true,
    );
  } finally {
    done.resolve("");
    fake.dispose();
  }
});
