import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { type Fake, text } from "../support/fake-api.ts";
import { alive, done, setup, start } from "./support.ts";

/** Starts a command with a program that left its process group and keeps writing to its output. */
async function escaped(fake: Fake) {
  const pipe = join(fake.home, "escaped-pid");
  execFileSync("mkfifo", [pipe]);
  const ready = readFile(pipe, "utf8");
  // It ends by itself, so that a failed test leaves nothing behind.
  const writer = `echo $$ > "${pipe}"; for i in $(seq 200); do echo tick; sleep 0.04; done`;
  const run = await start(fake, `setsid sh -c '${writer}' & sleep 1000`);
  return { ...run, escaped: Number((await ready).trim()) };
}

// macOS has no setsid command.
const linux = test.skipIf(process.platform !== "linux");

for (const [way, end] of [
  ["bg_kill", (fake: Fake, id: string) => fake.call("bg_kill", { id })],
  ["the end of the session", (fake: Fake) => fake.fire("session_shutdown", {})],
] as const) {
  linux(`${way} does not wait for a program outside the group that holds the output`, async () => {
    const fake = setup();
    const run = await escaped(fake);
    try {
      const before = performance.now();
      await end(fake, run.id);
      // 150 ms between the signals and 2000 ms after the last one.
      expect(performance.now() - before).toBeLessThan(3500);
      expect(alive(run.pid)).toBe(false);
      expect((await fake.api.jobs.get(run.id)!.result()).state).toBe("cancelled");
      expect(fake.entries.filter((entry) => entry.type === "numaru:bg-process-ended")).toHaveLength(1);
    } finally {
      if (alive(run.escaped)) process.kill(-run.escaped, "SIGKILL");
      await fake.fire("session_shutdown", {});
      fake.dispose();
    }
  });
}

/** Starts a command that ends at once and leaves a program running that holds its output. */
async function leaving(fake: Fake) {
  const run = await start(fake, "sleep 15 & echo $!; exit 3");
  await done(fake, run.id);
  const output = text(await fake.call("bg_output", { id: run.id }));
  return { ...run, output, left: Number(output.split("\n")[1]) };
}

test("a command has ended when its shell has, although a program it left holds the output", async () => {
  const fake = setup();
  try {
    fake.setSettings("background", { maxRunning: 1 });
    const run = await leaving(fake);
    expect(alive(run.left)).toBe(true);
    expect(run.output).toStartWith("completed; exit code 3;");
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("exit code 3");
    expect((await fake.call("bg_run", { command: "true" })).isError).toBeUndefined();
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

for (const [way, end] of [
  ["bg_kill", (fake: Fake, id: string) => fake.call("bg_kill", { id })],
  ["the end of the session", (fake: Fake) => fake.fire("session_shutdown", {})],
] as const) {
  test(`${way} ends what an ended command left in its group`, async () => {
    const fake = setup();
    try {
      const run = await leaving(fake);
      expect(alive(run.left)).toBe(true);
      await end(fake, run.id);
      expect(alive(run.left)).toBe(false);
      expect(fake.sent).toHaveLength(1);
    } finally {
      await fake.fire("session_shutdown", {});
      fake.dispose();
    }
  });
}

test("output that keeps coming after the shell has ended is still part of the result", async () => {
  const fake = setup();
  try {
    const { id } = await start(fake, "(for i in $(seq 15); do sleep 0.02; echo $i; done; echo LAST) & echo first");
    await done(fake, id);
    expect(fake.sent[0]!.text).toContain("LAST");
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("on Windows an ended command never signals its old pid; what it left keeps running", async () => {
  const fake = setup();
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const systemRoot = process.env.SystemRoot;
  const calls = join(fake.home, "taskkill-calls");
  try {
    const windir = join(fake.home, "windows");
    mkdirSync(join(windir, "System32"), { recursive: true });
    writeFileSync(join(windir, "System32", "taskkill.exe"), `#!/bin/sh\necho "$@" >> "${calls}"\n`, { mode: 0o755 });
    process.env.SystemRoot = windir;
    const run = await leaving(fake);
    expect(alive(run.left)).toBe(true);
    Object.defineProperty(process, "platform", { value: "win32" });
    const killed = await fake.call("bg_kill", { id: run.id });
    expect(killed.isError).toBeUndefined();
    expect(text(killed)).toContain("cannot be proved");
    expect(alive(run.left)).toBe(true);
    await fake.fire("session_shutdown", {});
    expect(alive(run.left)).toBe(true);
    expect(existsSync(calls)).toBe(false);
  } finally {
    Object.defineProperty(process, "platform", platform);
    if (systemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = systemRoot;
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
