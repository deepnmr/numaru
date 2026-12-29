// A lock file that a crashed owner cannot keep and a slow owner cannot lose. It holds the owner's pid, a mark only that
// owner knows, when the process was born and when it took the lock. Only proof that the owner is gone frees it, never age.
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { linkSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { callSignal } from "./call-signal.ts";
import { birthOf, differentBirth, processAlive, startOfSync } from "./process.ts";

export interface LockOptions {
  waitMs: number;
  /** Ends the wait; the signal of the enclosing tool call when none is given. */
  signal?: AbortSignal;
}
interface Seen {
  text: string;
  changedAt: number;
}
interface Owner {
  pid: number;
  birth: string | undefined;
  since: number;
}

/** A lock is written whole. One without an owner is what a crash of an older version left. */
const tornMs = 5000;
/** How long a comparison of birth times counts; on macOS it starts a program. */
const comparedMs = 1000;

function ownerOf({ text, changedAt }: Seen): Owner | undefined {
  const [pid, mark, birth, since] = text.split(" ");
  if (!/^[1-9]\d*$/.test(pid!) || !mark) return undefined;
  return { pid: Number(pid), birth: birth && birth !== "-" ? birth : undefined, since: Number(since) || changedAt };
}

/** Name of the program a process runs, for a person who has to find it: `node cli.js`, `git`. Undefined when unknown. */
export function commandOf(pid: number): string | undefined {
  let words: string[];
  try {
    if (process.platform === "linux") words = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    else if (process.platform === "darwin" || process.platform === "freebsd")
      words = execFileSync("/bin/ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"] }).trim().split(/\s+/);
    else return undefined;
  } catch {
    return undefined;
  }
  const [program = "", script] = words.map((word) => basename(word));
  if (program === "") return undefined;
  // A runtime alone says little: the script it runs tells one numaru process from another.
  return /^(node|nodejs|bun)$/.test(program) && script && !script.startsWith("-") ? `${program} ${script}` : program;
}

function duration(ms: number): string {
  for (const [size, unit] of [[86_400_000, "day"], [3_600_000, "hour"], [60_000, "minute"], [1000, "second"]] as const) {
    const count = Math.floor(ms / size);
    if (count >= 1) return `${count} ${unit}${count === 1 ? "" : "s"}`;
  }
  return "under a second";
}

export class LockTimeout extends Error {
  path: string;
  pid: number | undefined;
  cancelled: boolean;
  constructor(path: string, seen: Seen | undefined, { sameFor, cancelled = false }: { sameFor?: number; cancelled?: boolean } = {}) {
    const owner = seen && ownerOf(seen);
    const held = (since: number) => duration(Math.max(0, Date.now() - since));
    const name = !cancelled && owner && owner.pid !== process.pid ? commandOf(owner.pid) : undefined;
    super(
      cancelled
        ? `The call was cancelled while it waited for ${path}. Nothing was changed.`
        : sameFor !== undefined
        ? `This process (pid ${process.pid}) has held ${path} for ${duration(sameFor)} in another part of its work and did not let go. Try again; if it keeps failing, end the program and start it again.`
        : owner?.pid === process.pid
          ? `This process is itself at work under ${path}. Try again when that is done.`
          : owner
            ? `Process ${owner.pid}${name ? ` (${name})` : ""} has held ${path} for ${held(owner.since)}. Wait for it to finish, or end it with \`kill ${owner.pid}\`; do not delete the lock.`
            : seen
              ? `${path} names no owner. It is cleared by itself a few seconds after it was written. Try again.`
              : `${path} was in use all the time. Try again.`,
    );
    this.path = path;
    this.pid = sameFor !== undefined ? process.pid : owner?.pid;
    this.cancelled = cancelled;
  }
}

function look(path: string): Seen | undefined {
  try {
    return { text: readFileSync(path, "utf8"), changedAt: statSync(path).mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

let birth: string | undefined;
const record = () => `${process.pid} ${randomUUID()} ${(birth ??= birthOf(process.pid) ?? "-")} ${Date.now()}`;

/** Locks of this process that are released but could not be removed. */
const left = new Set<string>();
/** Text of a lock whose owner was found to be the right process, and until when that counts. */
const compared = new Map<string, number>();

function reused(owner: Owner, { text, changedAt }: Seen): boolean {
  if ((compared.get(text) ?? 0) > Date.now()) return false;
  let other: boolean;
  if (owner.birth !== undefined) {
    const present = birthOf(owner.pid);
    other = present !== undefined && differentBirth(owner.birth, present);
  } else {
    // A lock without a birth time cannot belong to a process that began well after it was written.
    const began = startOfSync(owner.pid);
    other = began !== null && began * 1000 > changedAt + 60_000;
  }
  if (!other) {
    if (compared.size > 100) compared.clear();
    compared.set(text, Date.now() + comparedMs);
  }
  return other;
}
function abandoned(seen: Seen): boolean {
  const owner = ownerOf(seen);
  if (!owner) return Date.now() - seen.changedAt > tornMs;
  return left.has(seen.text) || !processAlive(owner.pid) || reused(owner, seen);
}

/** File systems without hard links answer with one of these. */
const noLinks = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL"]);

/** Puts the whole text at the path at once. False when something is there already. */
function publish(path: string, text: string): boolean {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`);
  try {
    writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
    try {
      linkSync(temporary, path);
    } catch (error) {
      if (!noLinks.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      writeFileSync(path, text, { flag: "wx", mode: 0o600 });
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}
function release(path: string, text: string): void {
  try {
    if (look(path)?.text === text) rmSync(path, { force: true });
  } catch {
    left.add(text);
  }
}

/**
 * Removes an abandoned lock, and only the one that was looked at. Between a look and a removal another process may have
 * done the same and taken the lock, so all who want to remove this text first take a guard with its name and look again.
 */
export function clearAbandoned(path: string, seen: Seen): boolean {
  const guard = `${path}.reclaim-${createHash("sha256").update(seen.text).digest("hex").slice(0, 16)}`;
  const text = record();
  if (!publish(guard, text)) {
    const other = look(guard);
    if (other && abandoned(other)) clearAbandoned(guard, other);
    return false;
  }
  try {
    const now = look(path);
    if (!now) return true;
    if (now.text !== seen.text || !abandoned(now)) return false;
    rmSync(path, { force: true });
    left.delete(seen.text);
    return true;
  } finally {
    release(guard, text);
  }
}

/** One attempt. Returns the release function, or what is in the way. */
function attempt(path: string): (() => void) | { seen: Seen | undefined } {
  const seen = look(path);
  if (seen && !(abandoned(seen) && clearAbandoned(path, seen))) return { seen };
  const text = record();
  return publish(path, text) ? () => release(path, text) : { seen: look(path) };
}

/** Takes a lock that may be held for long. Undefined while somebody else has it. */
export function tryLock(path: string): (() => void) | undefined {
  const got = attempt(path);
  return typeof got === "function" ? got : undefined;
}
/** Whether a live process holds the lock right now. */
export function isLocked(path: string): boolean {
  const seen = look(path);
  return seen !== undefined && !abandoned(seen);
}

/**
 * Locks this process holds, for the work that runs inside them: work that takes the same lock again goes on under it. Work
 * that was started inside and outlives the lock sees it closed and waits like any other. Kept on globalThis, so that every
 * copy of this module in one process shares them.
 */
interface Registry {
  held: AsyncLocalStorage<ReadonlyMap<string, { open: boolean }>>;
  queues: Map<string, Queue>;
  sync: Set<string>;
}
interface Queue {
  tail: Promise<void>;
  heldSince: number | null;
}
const registry: Registry = ((globalThis as Record<symbol, Registry | undefined>)[Symbol.for("numaru.lock.registry")] ??= {
  held: new AsyncLocalStorage(),
  queues: new Map(),
  sync: new Set(),
});
/** How long the work of this process may hold a lock before the work of this process behind it gives up. */
export const inProcessWaitMs = 15_000;
const holds = (path: string) => registry.sync.has(path) || (registry.held.getStore()?.get(path)?.open ?? false);

/**
 * Waits until the earlier work of this process under the same lock is done. Only the head of this queue polls the file,
 * so that a waiter does not lose every round to its neighbours and the wait for other processes is its own.
 */
async function takeTurn(path: string, signal: AbortSignal | undefined): Promise<{ release: () => void; queue: Queue }> {
  const queue = registry.queues.get(path) ?? { tail: Promise.resolve(), heldSince: null };
  registry.queues.set(path, queue);
  const previous = queue.tail;
  const mine = Promise.withResolvers<void>();
  const tail = previous.then(() => mine.promise);
  queue.tail = tail;
  const release = () => {
    mine.resolve();
    if (queue.tail === tail) registry.queues.delete(path);
  };
  let done = false;
  void previous.then(() => (done = true));
  while (!done) {
    const heldFor = queue.heldSince === null ? 0 : Date.now() - queue.heldSince;
    if (signal?.aborted || heldFor >= inProcessWaitMs) {
      // The turn is handed on in order all the same.
      void previous.then(release);
      throw new LockTimeout(path, undefined, signal?.aborted ? { cancelled: true } : { sameFor: heldFor });
    }
    await Promise.race([previous, new Promise((next) => setTimeout(next, 50))]);
  }
  return { release, queue };
}

/** Runs a short change while no other process can change the same folder. Work inside it may take the same lock again. */
export async function withLock<T>(path: string, change: () => T | Promise<T>, { waitMs, signal = callSignal() }: LockOptions): Promise<T> {
  if (holds(path)) return change();
  const { release: next, queue } = await takeTurn(path, signal);
  try {
    const until = Date.now() + waitMs;
    let got = attempt(path);
    while (typeof got !== "function") {
      if (signal?.aborted) throw new LockTimeout(path, got.seen, { cancelled: true });
      if (Date.now() > until) throw new LockTimeout(path, got.seen);
      await new Promise((done) => setTimeout(done, 25));
      got = attempt(path);
    }
    queue.heldSince = Date.now();
    const mine = { open: true };
    try {
      return await registry.held.run(new Map([...(registry.held.getStore() ?? []), [path, mine]]), change);
    } finally {
      mine.open = false;
      queue.heldSince = null;
      got();
    }
  } finally {
    next();
  }
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** The same for changes that must not be split by other work of this process. Keep them very short. */
export function withLockSync<T>(path: string, change: () => T, { waitMs, signal = callSignal() }: LockOptions): T {
  if (holds(path)) return change();
  const until = Date.now() + waitMs;
  let got = attempt(path);
  while (typeof got !== "function") {
    // Nothing can abort while this thread waits; a call cancelled before it came here does not wait at all.
    if (signal?.aborted) throw new LockTimeout(path, got.seen, { cancelled: true });
    // While this thread waits, nothing else of this process can release the lock.
    if (Date.now() > until || (got.seen && ownerOf(got.seen)?.pid === process.pid)) throw new LockTimeout(path, got.seen);
    Atomics.wait(sleeper, 0, 0, 10);
    got = attempt(path);
  }
  registry.sync.add(path);
  try {
    return change();
  } finally {
    registry.sync.delete(path);
    got();
  }
}
