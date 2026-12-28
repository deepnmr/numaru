import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";

test("names address live tasks, keys and capped outcomes survive reopening, starts become interrupted", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  const reopened = fixture();
  try {
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    await fake.call("task", {
      tasks: [{ prompt: "work", name: "named", key: "key" }],
      background: true,
    });
    await started.promise;
    expect(
      (await fake.call("task_output", { name: "named" })).details,
    ).toMatchObject({ state: "running", key: "key" });
    expect(
      (await fake.call("task_send", { name: "named", text: "more" })).isError,
    ).not.toBe(true);
    expect(
      (
        await fake.call("task", {
          tasks: [{ prompt: "duplicate", name: "named" }],
        })
      ).isError,
    ).toBe(true);
    done.resolve("x".repeat(22000));
    await fake.jobs[0]?.job.result();
    reopened.entries.push(...structuredClone(fake.entries));
    expect(
      (await reopened.call("task_output", { name: "named" })).details,
    ).toMatchObject({
      text: "x".repeat(20000),
      key: "key",
      state: "completed",
    });
    reopened.api.context().session.entries.append("numaru:task", {
      id: "lost",
      name: "lost",
      state: "running",
      text: "",
    });
    await reopened.fire("session_start", { reason: "resume" });
    expect(
      (await reopened.call("task_output", { name: "lost" })).details,
    ).toMatchObject({ state: "interrupted" });
  } finally {
    done.resolve("");
    fake.dispose();
    reopened.dispose();
  }
});

test("cancel accepts names", async () => {
  const fake = fixture(),
    started = gate<void>();
  try {
    fake.childScript = (_options, signal) =>
      new Promise<string>((resolve) => {
        signal.addEventListener("abort", () => resolve(""));
        started.resolve();
      });
    await fake.call("task", {
      tasks: [{ prompt: "work", name: "named" }],
      background: true,
    });
    await started.promise;
    expect(
      (await fake.call("task_cancel", { name: "named" })).isError,
    ).not.toBe(true);
    await fake.jobs[0]?.job.result();
    expect(
      (await fake.call("task_output", { name: "named" })).details,
    ).toMatchObject({ state: "cancelled" });
  } finally {
    fake.dispose();
  }
});
