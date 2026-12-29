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

test("explore gets the web and code tools that are on, and reading tools stay open while it runs", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.activeTools = ["read", "bash", "edit", "web_search", "code_symbols", "code_rewrite", "todo"];
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    fake.shared
      .service<DelegateService>("delegate")
      .start({ prompt: "reader", agent: "explore" });
    await started.promise;
    expect(fake.children[0]?.options.tools).toEqual(["code_symbols", "web_search"]);
    const blocked = async (toolName: string, input = {}) =>
      (await fake.fire("tool_call", { toolName, toolCallId: toolName, input }))[0] !== undefined;
    for (const name of ["web_search", "web_fetch", "x_search", "code_search", "code_symbols", "code_diagnostics", "session_history"])
      expect([name, await blocked(name)]).toEqual([name, false]);
    expect(await blocked("memory", { op: "search", query: "x" })).toBe(false);
    for (const op of ["save", "delete", "apply_patch"])
      expect([op, await blocked("memory", { op })]).toEqual([op, true]);
    expect(await blocked("browser", { op: "open" })).toBe(true);
    expect(await blocked("browser", { op: "snapshot" })).toBe(false);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("while a reader runs, tools that only keep state go through and whatever can change files is blocked", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    fake.shared.service<DelegateService>("delegate").start({ prompt: "reader", agent: "explore" });
    await started.promise;
    const blocked = async (toolName: string, input = {}) =>
      (await fake.fire("tool_call", { toolName, toolCallId: toolName, input }))[0] !== undefined;
    const open: [string, object][] = [
      ["todo", { op: "view" }],
      ["ask", { questions: [] }],
      ["evidence", { plan: "p", criterion: 1, kind: "note" }],
      ["goal_status", {}],
      ["thread_read", { thread: "x" }],
      ["tool_search", { query: "thread" }],
      ["workflow", { action: "snapshot", run_id: "r" }],
      ["bg_output", { id: "1" }],
      ["monitor", { op: "list" }],
      ["code_rename", { path: "a.ts" }],
    ];
    for (const [name, input] of open) expect([name, await blocked(name, input)]).toEqual([name, false]);
    const shut: [string, object][] = [
      ["write", {}],
      ["edit", {}],
      ["bash", { command: "touch x" }],
      ["bg_run", { command: "ls" }],
      ["monitor", { op: "command", command: "make" }],
      ["workflow", { action: "start" }],
      ["team_create", {}],
      ["task_merge", { id: "x", mode: "patch" }],
      ["image_generate", { prompt: "x" }],
      ["some_mcp_write", {}],
    ];
    for (const [name, input] of shut) expect([name, await blocked(name, input)]).toEqual([name, true]);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});
