import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { DelegateService, WaitingService } from "../../src/services.ts";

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

test("a helper the closing session ends wakes nobody, and none is started after it", async () => {
  const fake = fixture();
  fake.childLimit = 1;
  try {
    fake.childScript = (_options, signal) =>
      new Promise<string>((resolve) =>
        signal.addEventListener("abort", () => resolve(""), { once: true }),
      );
    const service = fake.shared.service<DelegateService>("delegate");
    const ids = ["one", "two"].map((prompt) => service.start({ prompt }));
    await Bun.sleep(5);
    fake.children[0]?.cancel();
    await Bun.sleep(20);
    expect(fake.children).toHaveLength(1);
    expect(ids.map((id) => service.status(id)?.state)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    expect(service.status(ids[0] ?? "")).toMatchObject({ error: "The session ended while the helper was at work." });
    expect(fake.jobs.map((entry) => entry.job.state())).toEqual([
      "running",
      "running",
    ]);
    for (const { job } of fake.jobs) job.cancel();
    await Promise.all(fake.jobs.map((entry) => entry.job.result()));
    expect(fake.sent).toEqual([]);
  } finally {
    fake.dispose();
  }
});

test("only a run that answers once is told that background helpers end with it", async () => {
  for (const [mode, told] of [["print", true], ["json", true], ["rpc", false], ["tui", false]] as const) {
    const fake = fixture();
    fake.mode = mode;
    try {
      const result = await fake.call("task", { tasks: [{ prompt: "work" }], background: true });
      expect([mode, JSON.stringify(result).includes("without background")]).toEqual([mode, told]);
    } finally {
      fake.dispose();
    }
  }
});

test("a background task that is refused at once is still told, once", async () => {
  const fake = fixture();
  const done = gate<string>();
  try {
    fake.childScript = () => done.promise;
    const twin = { name: "x", prompt: "work" };
    const result = await fake.call("task", { tasks: [twin, twin], background: true });
    const { ids } = result.details as { ids: string[] };
    await fake.jobs[1]!.job.result();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("Live task name already exists: x");
    expect(fake.sent[0]!.text).toContain(ids[1]!);
    fake.setSettings("delegate", { maxQueued: 1 });
    await fake.call("task", { tasks: [{ prompt: "too many" }], background: true });
    await fake.jobs[2]!.job.result();
    expect(fake.sent[1]!.text).toContain("Task queue limit exceeded.");
    done.resolve("complete");
    await fake.jobs[0]!.job.result();
    expect(fake.sent).toHaveLength(3);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});
