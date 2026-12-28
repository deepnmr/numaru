// At most N wakes run at once on this computer, over all sessions. One small file per place in use.
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir } from "../core/private-files.ts";

/** No wake lives longer than five minutes, so an older file was left behind. */
const staleMs = 6 * 60_000;

function abandoned(path: string): boolean {
  try {
    if (Date.now() - statSync(path).mtimeMs > staleMs) return true;
    const pid = Number(readFileSync(path, "utf8").split(" ")[0]);
    // An empty file is being written right now.
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function take(folder: string, count: number): (() => void) | undefined {
  const mark = `${process.pid} ${randomUUID()}`;
  for (let place = 1; place <= count; place++) {
    const path = join(folder, `wake-${place}`);
    if (abandoned(path)) {
      try {
        const away = `${path}.${randomUUID()}`;
        renameSync(path, away);
        rmSync(away, { force: true });
      } catch {
        // Another session cleared it first.
      }
    }
    try {
      writeFileSync(path, mark, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    return () => {
      try {
        if (readFileSync(path, "utf8") === mark) rmSync(path);
      } catch {
        // Already gone.
      }
    };
  }
  return undefined;
}

/** Waits a bounded time for a free place. Returns its release function, or undefined when all stay busy. */
export async function acquireSlot(
  folder: string,
  count: number,
  signal: AbortSignal,
  waitMs = 15_000,
): Promise<(() => void) | undefined> {
  ensurePrivateDir(folder);
  const until = Date.now() + waitMs;
  while (!signal.aborted) {
    const release = take(folder, count);
    if (release) return release;
    if (Date.now() >= until) return undefined;
    await new Promise<void>((done) => {
      setTimeout(done, 200).unref();
    });
  }
  return undefined;
}
