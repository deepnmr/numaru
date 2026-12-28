import { expect, test } from "bun:test";
import { alive, setup, start } from "./support.ts";
import { text } from "../support/fake-api.ts";

test("stdin requires command permission before writing", async () => {
  const fake = setup();
  try {
    fake.flags.set("yolo", true);
    const { id } = await start(fake, "cat");
    const checked: string[] = [];
    const guard = fake.shared.service<{
      shellVerdict(command: string): { action: string; reason: string };
    }>("guard");
    guard.shellVerdict = (command) => {
      checked.push(command);
      return { action: "deny", reason: "test denial" };
    };
    const result = await fake.call("bg_input", { id, text: "hello\n" });
    expect(result.isError).toBe(true);
    expect(checked).toContain("hello\n");
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("YOLO permits permission-checked headless process input", async () => {
  const fake = setup();
  try {
    fake.flags.set("yolo", true);
    const { id } = await start(fake, "read line; printf '%s' \"$line\"");
    expect(
      (await fake.call("bg_input", { id, text: "hello\n" })).isError,
    ).not.toBe(true);
    await fake.api.jobs.get(id)!.result();
    expect(text(await fake.call("bg_output", { id }))).toContain("hello");
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("YOLO approves shell commands that would ask, never those that are denied", async () => {
  const fake = setup();
  try {
    const guard = fake.shared.service<{
      shellVerdict(command: string): { action: string; reason: string };
    }>("guard");
    guard.shellVerdict = (command) => ({ action: command === "true" ? "ask" : "deny", reason: "test" });
    expect((await fake.call("bg_run", { command: "true" })).isError).toBe(true);
    fake.flags.set("yolo", true);
    expect((await fake.call("bg_run", { command: "true" })).isError).not.toBe(true);
    expect((await fake.call("bg_run", { command: "false" })).isError).toBe(true);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("restored monitors require explicit authorization", async () => {
  const fake = setup();
  try {
    await fake.call("monitor", {
      op: "command",
      command: "cat",
      pattern: "READY",
    });
    await fake.fire("session_start", { reason: "resume" });
    expect(fake.watches).toHaveLength(1);
    fake.flags.set("yolo", true);
    await fake.fire("session_start", { reason: "resume" });
    expect(fake.watches).toHaveLength(2);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("a command that has ended but was not collected yet does not break the end of the session", async () => {
  const fake = setup();
  try {
    fake.flags.set("yolo", true);
    await start(fake, "true");
    const { pid } = await start(fake, "sleep 1000");
    // Nothing of this process runs meanwhile, so the first command stays in the list of the system.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    await fake.fire("session_shutdown", {});
    expect(alive(pid)).toBe(false);
  } finally {
    fake.dispose();
  }
});
