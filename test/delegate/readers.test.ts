import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { DelegateService } from "../../src/services.ts";

test("three readers run concurrently up to the task cap", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    let running = 0,
      peak = 0;
    fake.childScript = async () => {
      running++;
      peak = Math.max(peak, running);
      if (running === 3) started.resolve();
      try {
        return await done.promise;
      } finally {
        running--;
      }
    };
    const result = fake.shared.service<DelegateService>("delegate").run(
      Array.from({ length: 3 }, () => ({
        prompt: "reader",
        agent: "explore",
      })),
    );
    await started.promise;
    for (const toolName of ["read", "grep", "find", "ls"]) {
      expect(
        await fake.fire("tool_call", {
          toolName,
          toolCallId: toolName,
          input: {},
        }),
      ).toEqual([undefined]);
    }
    expect(peak).toBe(3);
    done.resolve("read");
    expect(await result).toHaveLength(3);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("workers wait for readers, batch outcomes preserve order, and parent mutations are blocked only during readers", async () => {
  const fake = fixture(),
    readerDone = gate<string>(),
    readersStarted = gate<void>(),
    workerStarted = gate<void>();
  try {
    let readers = 0;
    fake.childScript = (options) => {
      if (options.prompt.startsWith("reader")) {
        if (++readers === 2) readersStarted.resolve();
        return readerDone.promise;
      }
      workerStarted.resolve();
      return "worker";
    };
    const service = fake.shared.service<DelegateService>("delegate");
    const result = service.run([
      { prompt: "reader one", agent: "explore" },
      { prompt: "reader two", agent: "explore" },
      { prompt: "worker" },
    ]);
    await readersStarted.promise;
    expect(fake.children).toHaveLength(2);
    const blocked = await fake.fire("tool_call", {
      toolName: "edit",
      toolCallId: "parent-edit",
      input: {},
    });
    expect(blocked).toContainEqual({
      block: true,
      reason: expect.stringMatching(/read-only helper.*Wait.*task_cancel/),
    });
    readerDone.resolve("reader");
    await workerStarted.promise;
    expect((await result).map((outcome) => outcome.text)).toEqual([
      "reader",
      "reader",
      "worker",
    ]);
    expect(
      await fake.fire("tool_call", {
        toolName: "edit",
        toolCallId: "after",
        input: {},
      }),
    ).toEqual([undefined]);
  } finally {
    readerDone.resolve("");
    fake.dispose();
  }
});

test("background reader blocks parent editing until it ends", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    fake.shared
      .service<DelegateService>("delegate")
      .start({ prompt: "reader", agent: "explore" });
    await started.promise;
    for (const toolName of ["write", "edit", "bash"])
      expect(
        await fake.fire("tool_call", {
          toolName,
          toolCallId: toolName,
          input: {},
        }),
      ).toContainEqual({
        block: true,
        reason: expect.stringContaining("task_cancel"),
      });
    const shell = (command: string) =>
      fake.fire("tool_call", { toolName: "bash", toolCallId: "shell", input: { command } });
    expect(await shell("git diff | head -5")).toEqual([undefined]);
    expect(await shell("git diff > out")).toContainEqual({ block: true, reason: expect.stringContaining("Redirections") });
    done.resolve("done");
    await fake.jobs[0]?.job.result();
    expect(
      await fake.fire("tool_call", {
        toolName: "edit",
        toolCallId: "after",
        input: {},
      }),
    ).toEqual([undefined]);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});
