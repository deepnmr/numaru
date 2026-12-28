// A lock file that a crashed owner cannot keep: it holds the owner's pid and a mark only that owner knows.
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

export class LockTimeout extends Error {
  path: string;
  constructor(path: string) {
    super(`Another live process has held ${path} for too long. Try again; do not delete the lock.`);
    this.path = path;
  }
}
export interface LockOptions {
  waitMs: number;
  /** After this time a lock counts as left behind even when its pid is alive. */
  staleMs: number;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other answer means that the process exists but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function abandoned(path: string, staleMs: number): boolean {
  try {
    if (Date.now() - statSync(path).mtimeMs > staleMs) return true;
    const pid = Number(readFileSync(path, "utf8").split(" ")[0]);
    return Number.isInteger(pid) && pid > 0 && !processAlive(pid);
  } catch {
    // Released between the two looks.
    return false;
  }
}

/** One attempt. Returns the release function, or undefined while somebody else holds the lock. */
function attempt(path: string, staleMs: number): (() => void) | undefined {
  const mark = `${process.pid} ${randomUUID()}`;
  for (let round = 0; round < 2; round++) {
    try {
      writeFileSync(path, mark, { flag: "wx", mode: 0o600 });
      return () => {
        if (existsSync(path) && readFileSync(path, "utf8") === mark) rmSync(path);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (!abandoned(path, staleMs)) return undefined;
    const away = `${path}.${randomUUID()}`;
    try {
      renameSync(path, away);
      rmSync(away, { force: true });
    } catch {
      // Another process cleared it first.
    }
  }
  return undefined;
}

/** Runs a short change while no other process can change the same folder. */
export async function withLock<T>(path: string, change: () => T | Promise<T>, { waitMs, staleMs }: LockOptions): Promise<T> {
  const until = Date.now() + waitMs;
  let release = attempt(path, staleMs);
  while (!release) {
    if (Date.now() > until) throw new LockTimeout(path);
    await new Promise((done) => setTimeout(done, 25));
    release = attempt(path, staleMs);
  }
  try {
    return await change();
  } finally {
    release();
  }
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** The same for changes that must not be split by other work of this process. Keep them very short. */
export function withLockSync<T>(path: string, change: () => T, { waitMs, staleMs }: LockOptions): T {
  const until = Date.now() + waitMs;
  let release = attempt(path, staleMs);
  while (!release) {
    if (Date.now() > until) throw new LockTimeout(path);
    Atomics.wait(sleeper, 0, 0, 10);
    release = attempt(path, staleMs);
  }
  try {
    return change();
  } finally {
    release();
  }
}
