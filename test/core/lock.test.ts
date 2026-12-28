import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearAbandoned, isLocked, LockTimeout, tryLock, withLock, withLockSync } from "../../src/core/lock.ts";
import { birthOf, differentBirth, gone, startOf } from "../../src/core/process.ts";
import { acquireSlot } from "../../src/kibitzer/slots.ts";

let dir = "";
let lock = "";
const running: ChildProcess[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "numaru-lock-"));
  lock = join(dir, "lock");
  writeFileSync(join(dir, "counter"), "0");
});
afterEach(() => {
  for (const child of running.splice(0)) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
const mark = "00000000-0000-4000-8000-000000000000";
const age = (path: string, seconds: number) => utimesSync(path, Date.now() / 1000 - seconds, Date.now() / 1000 - seconds);
const seen = () => ({ text: readFileSync(lock, "utf8"), changedAt: statSync(lock).mtimeMs });
const start = (command: string, ...args: string[]) => {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  running.push(child);
  return child;
};
const contender = (rounds: number, mode: string) => start(process.execPath, join(import.meta.dir, "lock-worker.ts"), dir, String(rounds), mode);
const failure = (run: () => unknown): LockTimeout => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(LockTimeout);
    return error as LockTimeout;
  }
  throw new Error("the lock was taken");
};

test("many processes that find the lock of a crashed one never work at the same time", async () => {
  writeFileSync(lock, `999999 ${mark}`);
  const all = Array.from({ length: 12 }, () => contender(40, "crash"));
  const ends = await Promise.all(
    all.map(async (child) => {
      let problem = "";
      child.stderr!.on("data", (chunk) => (problem += String(chunk)));
      const code = await new Promise((done) => child.on("close", done));
      return `${code}${problem.slice(0, 300)}`;
    }),
  );
  expect(new Set(ends)).toEqual(new Set(["0"]));
  expect(readFileSync(join(dir, "counter"), "utf8")).toBe("480");
  expect(readdirSync(dir).sort()).toEqual(["counter", "lock"]);
});

test("a live owner keeps the lock however old it is; the error names it; a killed owner loses it at once", async () => {
  const owner = contender(1, "hold");
  await new Promise((done) => owner.stdout!.once("data", done));
  age(lock, 86_400);
  const error = failure(() => withLockSync(lock, () => 1, { waitMs: 50 }));
  expect(error.pid).toBe(owner.pid);
  expect(error.message).toMatch(new RegExp(`^Process ${owner.pid} has held .* for \\d+ s\\.`));
  expect(isLocked(lock)).toBe(true);
  owner.kill("SIGKILL");
  await new Promise((done) => owner.once("close", done));
  expect(isLocked(lock)).toBe(false);
  expect(await withLock(lock, () => "mine", { waitMs: 0 })).toBe("mine");
  expect(existsSync(lock)).toBe(false);
});

test("a pid that was handed out again does not keep the lock", () => {
  const { pid } = start("sleep", "30");
  const birth = birthOf(pid!)!;
  writeFileSync(lock, `${pid} ${mark} ${birth} ${Date.now()}`);
  expect(isLocked(lock)).toBe(true);
  writeFileSync(lock, `${pid} ${mark.replace("0", "1")} ${birth.replace(/\d+$/, "1")} ${Date.now()}`);
  expect(withLockSync(lock, () => "mine", { waitMs: 0 })).toBe("mine");
  // Older versions wrote no birth. The process cannot be the owner when it began after the lock was written.
  writeFileSync(lock, `${pid} ${mark.replace("0", "2")}`);
  expect(isLocked(lock)).toBe(true);
  writeFileSync(lock, `${pid} ${mark.replace("0", "3")}`);
  age(lock, 3600);
  expect(withLockSync(lock, () => "mine", { waitMs: 0 })).toBe("mine");
});

test("a lock without an owner is kept for five seconds, then cleared", () => {
  writeFileSync(lock, "");
  expect(failure(() => withLockSync(lock, () => 1, { waitMs: 0 })).message).toContain("names no owner");
  age(lock, 6);
  expect(withLockSync(lock, () => "mine", { waitMs: 0 })).toBe("mine");
});

test("only the lock that was looked at is cleared, and a guard left behind does not stay in the way", () => {
  writeFileSync(lock, `999999 ${mark}`);
  const old = seen();
  const release = tryLock(lock)!;
  const mine = readFileSync(lock, "utf8");
  expect(clearAbandoned(lock, old)).toBe(false);
  expect(readFileSync(lock, "utf8")).toBe(mine);
  release();

  writeFileSync(lock, old.text);
  clearAbandoned(lock, seen());
  expect(existsSync(lock)).toBe(false);
  writeFileSync(lock, old.text);
  
  writeFileSync(`${lock}.reclaim-${createHash("sha256").update(old.text).digest("hex").slice(0, 16)}`, `999998 ${mark}`);
  expect(withLockSync(lock, () => "mine", { waitMs: 1000 })).toBe("mine");
  expect(readdirSync(dir)).toEqual(["counter"]);
});

test("waiting for a lock this process holds itself fails at once instead of standing still", async () => {
  await withLock(
    lock,
    () => {
      const began = Date.now();
      expect(failure(() => withLockSync(lock, () => 1, { waitMs: 10_000 })).message).toContain("itself at work");
      expect(Date.now() - began).toBeLessThan(2000);
    },
    { waitMs: 0 },
  );
  // Work of the same process that can wait does wait.
  const order: string[] = [];
  await Promise.all(["a", "b"].map((name) => withLock(lock, async () => { order.push(name, name); await Bun.sleep(5); }, { waitMs: 2000 })));
  expect(order).toHaveLength(4);
  expect(order[0]).toBe(order[1]!);
});

test("the places of the advisor are taken, given back and freed from a process that is gone", async () => {
  const none = new AbortController().signal;
  const first = await acquireSlot(dir, 2, none, 0);
  writeFileSync(join(dir, "wake-2"), `999999 ${mark}`);
  const second = await acquireSlot(dir, 2, none, 0);
  expect([typeof first, typeof second]).toEqual(["function", "function"]);
  age(join(dir, "wake-1"), 3600);
  expect(await acquireSlot(dir, 2, none, 0)).toBeUndefined();
  first!();
  expect(await acquireSlot(dir, 2, none, 0)).toBeFunction();
});

test("the same moment told twice is one process; answers of different kinds prove nothing", async () => {
  expect(differentBirth("ps:100", "ps:101")).toBe(false);
  expect(differentBirth("ps:100", "ps:110")).toBe(true);
  expect(differentBirth("boot:a:100", "boot:a:101")).toBe(true);
  expect(differentBirth("boot:a:100", "ps:5")).toBe(false);
  const started = await startOf(process.pid);
  expect(await gone({ pid: process.pid, started: String(Number(started) + 1) })).toBe(false);
  expect(await gone({ pid: process.pid, started: String(Number(started) - 100) })).toBe(true);
  expect(await gone({ pid: 999_999, started: null })).toBe(true);
});
