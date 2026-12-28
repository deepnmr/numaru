// At most N wakes run at once on this computer, over all sessions. One small file per place in use.
import { join } from "node:path";
import { tryLock } from "../core/lock.ts";
import { ensurePrivateDir } from "../core/private-files.ts";

function take(folder: string, count: number): (() => void) | undefined {
  for (let place = 1; place <= count; place++) {
    const release = tryLock(join(folder, `wake-${place}`));
    if (release) return release;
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
