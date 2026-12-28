import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { DelegateService } from "../../src/services.ts";

test("children never receive task or a model-provided cwd and respect engine cap", async () => {
  const fake = fixture(),
    started = gate<void>(),
    done = gate<string>();
  try {
    fake.childLimit = 1;
    fake.setSettings("delegate", { maxConcurrent: 32 });
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    const run = fake.call("task", {
      tasks: [{ prompt: "one", cwd: "/untrusted" }, { prompt: "two" }],
    });
    await started.promise;
    expect(fake.children).toHaveLength(1);
    expect(fake.children[0]?.options.tools).not.toContain("task");
    expect(fake.children[0]?.options.cwd).toBe(fake.home);
    done.resolve("done");
    await run;
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("queue limit counts queued plus running tasks", async () => {
  const fake = fixture(),
    started = gate<void>(),
    done = gate<string>();
  try {
    fake.setSettings("delegate", {
      maxConcurrent: 1,
      maxQueued: 2,
      timeoutMinutes: 0,
    });
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    const service = fake.shared.service<DelegateService>("delegate");
    service.start({ prompt: "first" });
    await started.promise;
    service.start({ prompt: "queued" });
    const rejected = service.start({ prompt: "excess" });
    expect(service.status(rejected)?.state).toBe("failed");
    expect(
      JSON.stringify(
        (await fake.call("task_output", { id: rejected })).details,
      ),
    ).toContain("queue limit");
    done.resolve("done");
    await Promise.all(fake.jobs.map((entry) => entry.job.result()));
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("timeout cancels and records a timeout note", async () => {
  const fake = fixture();
  try {
    fake.setSettings("delegate", { timeoutMinutes: 0.00001 });
    fake.childScript = (_options, signal) =>
      new Promise<string>((resolve) =>
        signal.addEventListener("abort", () => resolve(""), { once: true }),
      );
    const outcome = await fake.call("task", { tasks: [{ prompt: "wait" }] });
    expect(outcome.details).toMatchObject([
      { state: "cancelled", error: expect.stringContaining("timeout") },
    ]);
  } finally {
    fake.dispose();
  }
});
