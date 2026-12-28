// A lock file that a crashed owner cannot keep and a slow owner cannot lose. It holds the owner's pid, a mark only that
// owner knows, when the process was born and when it took the lock. Only proof that the owner is gone frees it, never age.
import { createHash, randomUUID } from "node:crypto";
import { linkSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { birthOf, differentBirth, processAlive, startOfSync } from "./process.ts";

export interface LockOptions {
  waitMs: number;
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

export class LockTimeout extends Error {
  path: string;
  pid: number | undefined;
  constructor(path: string, seen: Seen | undefined) {
    const owner = seen && ownerOf(seen);
    super(
      owner?.pid === process.pid
        ? `This process is itself at work under ${path}. Try again when that is done.`
        : owner
          ? `Process ${owner.pid} has held ${path} for ${Math.max(0, Math.round((Date.now() - owner.since) / 1000))} s. Try again; if that process hangs, end it. Do not delete the lock.`
          : seen
            ? `${path} names no owner. It is cleared by itself a few seconds after it was written. Try again.`
            : `${path} was in use all the time. Try again.`,
    );
    this.path = path;
    this.pid = owner?.pid;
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

/** Runs a short change while no other process can change the same folder. */
export async function withLock<T>(path: string, change: () => T | Promise<T>, { waitMs }: LockOptions): Promise<T> {
  const until = Date.now() + waitMs;
  let got = attempt(path);
  while (typeof got !== "function") {
    if (Date.now() > until) throw new LockTimeout(path, got.seen);
    await new Promise((done) => setTimeout(done, 25));
    got = attempt(path);
  }
  try {
    return await change();
  } finally {
    got();
  }
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** The same for changes that must not be split by other work of this process. Keep them very short. */
export function withLockSync<T>(path: string, change: () => T, { waitMs }: LockOptions): T {
  const until = Date.now() + waitMs;
  let got = attempt(path);
  while (typeof got !== "function") {
    // While this thread waits, nothing else of this process can release the lock.
    if (Date.now() > until || (got.seen && ownerOf(got.seen)?.pid === process.pid)) throw new LockTimeout(path, got.seen);
    Atomics.wait(sleeper, 0, 0, 10);
    got = attempt(path);
  }
  try {
    return change();
  } finally {
    got();
  }
}
