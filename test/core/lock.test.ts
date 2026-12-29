import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outsideCall, withCallSignal } from "../../src/core/call-signal.ts";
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
  expect(error.message).toMatch(new RegExp(`^Process ${owner.pid} \\(bun lock-worker\\.ts\\) has held .* for (under a second|\\d+ seconds?)\\. Wait for it to finish, or end it with \`kill ${owner.pid}\`; do not delete the lock\\.$`));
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

test("work inside a lock takes it again; other work of this process that cannot wait fails at once", async () => {
  const inner = await withLock(lock, async () => [await withLock(lock, () => "async", { waitMs: 0 }), withLockSync(lock, () => withLockSync(lock, () => "sync", { waitMs: 0 }), { waitMs: 0 })], { waitMs: 0 });
  expect(inner).toEqual(["async", "sync"]);
  const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
  const holding = withLock(lock, () => held, { waitMs: 0 });
  await Bun.sleep(20);
  const began = Date.now();
  expect(failure(() => withLockSync(lock, () => 1, { waitMs: 10_000 })).message).toContain("itself at work");
  expect(Date.now() - began).toBeLessThan(2000);
  letGo();
  await holding;
  expect(existsSync(lock)).toBe(false);
});

test("work started inside a lock that outlives it does not count as inside any longer", async () => {
  let late: Promise<string> | undefined;
  let start!: () => void;
  const started = new Promise<void>((done) => (start = done));
  await withLock(
    lock,
    () => {
      late = started.then(() => withLock(lock, () => "late", { waitMs: 100 }));
    },
    { waitMs: 100 },
  );
  const release = tryLock(lock)!;
  start();
  expect((await rejection(late!)).message).toContain("itself at work");
  release();
});

test("work of this process behind another stops waiting when its call is cancelled, and the turn goes on", async () => {
  let end!: () => void;
  const first = withLock(lock, () => new Promise<void>((done) => (end = done)), { waitMs: 100 });
  await Bun.sleep(20);
  const signal = new AbortController();
  const second = rejection(withLock(lock, () => "second", { waitMs: 100, signal: signal.signal }));
  const third = withLock(lock, () => "third", { waitMs: 100 });
  signal.abort();
  expect((await second).cancelled).toBe(true);
  end();
  await first;
  expect(await third).toBe("third");
});

test("work of the same process waits its turn in order and never at the same time", async () => {
  const order: string[] = [];
  const work = (name: string, ms: number) =>
    withLock(
      lock,
      async () => {
        order.push(`${name}+`);
        await Bun.sleep(ms);
        order.push(`${name}-`);
      },
      { waitMs: 2000 },
    );
  // Polling alone would let c, which looks again just before b does, overtake b.
  const all = [work("a", 30), work("b", 5)];
  await Bun.sleep(24);
  all.push(work("c", 5));
  await Promise.all(all);
  expect(order).toEqual(["a+", "a-", "b+", "b-", "c+", "c-"]);
});

test("work of this process that holds a lock for 15 seconds lets the work behind it fail, and the turn goes on in order", async () => {
  const { promise: held, resolve: letGo } = Promise.withResolvers<void>();
  const holding = withLock(lock, () => held, { waitMs: 0 });
  const began = Date.now();
  const waiting = withLock(lock, () => "never", { waitMs: 60_000 }).catch((error: unknown) => error);
  const after = withLock(lock, () => "after", { waitMs: 60_000 }).catch((error: unknown) => error);
  const error = (await waiting) as LockTimeout;
  expect(error).toBeInstanceOf(LockTimeout);
  expect(error.message).toMatch(new RegExp(`^This process \\(pid ${process.pid}\\) has held .* for 15 seconds in another part of its work`));
  expect(Date.now() - began).toBeGreaterThanOrEqual(15_000);
  letGo();
  await holding;
  expect(await after).toBe("after");
}, 30_000);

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

const heldElsewhere = () => {
  const { pid } = start("sleep", "30");
  writeFileSync(lock, `${pid} ${mark} ${birthOf(pid!)!} ${Date.now()}`);
};
const rejection = async (work: Promise<unknown>): Promise<LockTimeout> => {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(LockTimeout);
    return error as LockTimeout;
  }
  throw new Error("the lock was taken");
};

test("a cancelled call stops waiting for a lock at once, whether its signal is given or comes with the call", async () => {
  const release = tryLock(lock)!;
  let ran = 0;
  const given = new AbortController();
  const began = Date.now();
  setTimeout(() => given.abort(), 50);
  const error = await rejection(withLock(lock, () => ran++, { waitMs: 10_000, signal: given.signal }));
  expect([error.cancelled, error.message]).toEqual([true, `The call was cancelled while it waited for ${lock}. Nothing was changed.`]);
  const call = new AbortController();
  setTimeout(() => call.abort(), 50);
  expect((await rejection(withCallSignal(call.signal, () => withLock(lock, () => ran++, { waitMs: 10_000 })))).cancelled).toBe(true);
  expect(Date.now() - began).toBeLessThan(2000);
  expect(ran).toBe(0);
  // Without a cancel the wait goes on to its limit.
  expect((await rejection(withLock(lock, () => ran++, { waitMs: 100 }))).cancelled).toBe(false);
  release();
});

test("work that outlives its call or leaves it on purpose waits for the lock although the signal aborts", async () => {
  const release = tryLock(lock)!;
  const signal = new AbortController();
  let later: Promise<string> | undefined;
  let apart: Promise<string> | undefined;
  await withCallSignal(signal.signal, async () => {
    later = withLock(lock, () => "later", { waitMs: 5000 });
  });
  signal.abort();
  await withCallSignal(signal.signal, async () => {
    apart = outsideCall(() => withLock(lock, () => "apart", { waitMs: 5000 }));
  });
  await Bun.sleep(100);
  release();
  expect(await Promise.all([later, apart])).toEqual(["later", "apart"]);
});

test("a short lock of another process is not waited for by a call that was cancelled before", () => {
  heldElsewhere();
  const began = Date.now();
  const error = failure(() => withLockSync(lock, () => 1, { waitMs: 5000, signal: AbortSignal.abort() }));
  expect([error.cancelled, Date.now() - began < 1000]).toEqual([true, true]);
  expect(failure(() => withLockSync(lock, () => 1, { waitMs: 50 })).cancelled).toBe(false);
});
