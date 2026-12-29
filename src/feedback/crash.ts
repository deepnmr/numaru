// A run in a terminal leaves `running/<pid>.json` while it lives and takes it away when it stops cleanly. A file whose
// process is gone at the next start is a run that ended without a clean stop.
import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";

/** A claim stays a day longer than its marker, so a start that listed the marker just before it went still finds it. */
const claimMs = 24 * 60 * 60 * 1000;

export interface CrashIo {
  pid: number;
  /** Whether the run that wrote a marker still lives: the same pid may belong to another process by now. */
  alive(pid: number, mark: string | undefined, writtenAt: number | undefined): boolean;
  /** Tells this process apart from a later one with its pid. */
  mark(): string;
  now(): Date;
}

const written = (path: string) => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
};

const age = (path: string, now: Date) => {
  try {
    return now.getTime() - statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

/** The text of a marker, "" when it cannot be read, undefined when another start took it away first. */
function readMarker(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "";
  }
}

/** Creating a file with `wx` succeeds for exactly one process, so one start reports each stopped run. */
function claim(path: string): boolean {
  try {
    closeSync(openSync(path, "wx", 0o600));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

export function createCrashMarker(dir: string, io: CrashIo) {
  const running = join(dir, "running");
  const claims = join(dir, "claims");
  let own: string | undefined;
  return {
    /** The starts of the runs that ended without a clean stop, each reported once. */
    takeStopped(): string[] {
      let names: string[];
      try {
        names = readdirSync(running);
      } catch {
        return [];
      }
      ensurePrivateDir(claims);
      const found: string[] = [];
      const live = new Set<string>();
      for (const name of names) {
        const pid = Number(name.replace(/\.json$/, ""));
        if (!Number.isInteger(pid) || pid === io.pid) continue;
        const path = join(running, name);
        const text = readMarker(path);
        if (text === undefined) continue;
        let recorded: { startedAt?: unknown; mark?: unknown } = {};
        try {
          recorded = JSON.parse(text) as typeof recorded;
        } catch {
          // A marker that cannot be read is still a run without a clean stop; only its start is unknown.
        }
        if (io.alive(pid, typeof recorded.mark === "string" ? recorded.mark : undefined, written(path))) continue;
        const print = createHash("sha256").update(name).update("\0").update(text).digest("hex");
        live.add(print);
        if (!claim(join(claims, print))) {
          // Another start reports it. A day-old claim whose marker is still here lost its owner on the way.
          if (age(join(claims, print), io.now()) > claimMs) rmSync(path, { force: true });
          continue;
        }
        rmSync(path, { force: true });
        found.push(typeof recorded.startedAt === "string" ? recorded.startedAt : "at an unknown time");
      }
      for (const name of readdirSync(claims)) if (!live.has(name) && age(join(claims, name), io.now()) > claimMs) rmSync(join(claims, name), { force: true });
      return found;
    },
    markRunning(): void {
      ensurePrivateDir(running);
      own = join(running, `${io.pid}.json`);
      writePrivateFile(own, JSON.stringify({ pid: io.pid, mark: io.mark(), startedAt: io.now().toISOString() }));
    },
    markStopped(): void {
      if (own !== undefined) rmSync(own, { force: true });
      own = undefined;
    },
  };
}
