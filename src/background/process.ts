import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import {
  ensurePrivateDir,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";
import { birthOf, differentBirth, processAlive, signalGroup } from "../core/process.ts";

const exec = promisify(execFile);
export interface ProcessRecord {
  id: string;
  pid: number;
  pgid: number;
  /** From `birthOf`: separates this process from whatever receives its pid afterwards. */
  birth?: string | undefined;
  /** What versions before `birth` wrote: the words of `ps`, in the time zone of that moment. */
  startTime?: string;
  command: string;
  title: string;
}

export function saveProcess(configRoot: string, record: ProcessRecord): void {
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(record.id))
    throw new Error("Invalid process record id.");
  writePrivateFile(
    join(
      ensurePrivateDir(join(configRoot, "background-processes")),
      `${record.id}.json`,
    ),
    JSON.stringify(record),
  );
}

export function ownsProcess(
  configRoot: string,
  record: ProcessRecord,
): boolean {
  if (!/^[a-zA-Z0-9-]{1,128}$/.test(record.id)) return false;
  try {
    return (
      JSON.stringify(
        readJsonFile(
          join(configRoot, "background-processes", `${record.id}.json`),
        ),
      ) === JSON.stringify(record)
    );
  } catch {
    return false;
  }
}

async function ps(field: string, pid: number): Promise<string | undefined> {
  try {
    const { stdout } = await exec(
      "/bin/ps",
      ["-o", `${field}=`, "-p", String(pid)],
      {
        timeout: 2000,
        maxBuffer: 65536,
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      },
    );
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function startTime(pid: number) {
  return ps("lstart", pid);
}

/** Births read in different ways say nothing about each other. */
const kind = (birth: string) => birth.slice(0, birth.indexOf(":"));

/** What becomes of a pid from a record: "unreadable" proves neither that it is ours nor that ours has ended. */
export type Identity = "ours" | "ended" | "unreadable";

function byBirth(birth: string, pid: number): Identity {
  const present = birthOf(pid);
  if (present === undefined || kind(present) !== kind(birth))
    return "unreadable";
  return differentBirth(birth, present) ? "ended" : "ours";
}

async function byWords(words: string, pid: number): Promise<Identity> {
  const present = await startTime(pid);
  const seconds =
    Math.abs(Date.parse(`${words} UTC`) - Date.parse(`${present} UTC`)) / 1000;
  if (Number.isNaN(seconds)) return "unreadable";
  // `ps` works the time out from the running clock: the same process can move by a second.
  if (seconds <= 2) return "ours";
  // Whole quarters of an hour, up to the widest distance on earth, can be another time zone.
  const quarter = 15 * 60;
  const rest = Math.abs(seconds - Math.round(seconds / quarter) * quarter);
  return rest <= 2 && seconds <= 26 * 3600 + 2 ? "unreadable" : "ended";
}

/** Whether the process of the record is the one that has its pid now. */
export async function identify(record: ProcessRecord): Promise<Identity> {
  const { pid, birth, startTime: words } = record;
  if (!processAlive(pid)) return "ended";
  let found: Identity = "unreadable";
  if (birth !== undefined) found = byBirth(birth, pid);
  else if (words !== undefined) found = await byWords(words, pid);
  // It may have ended while it was looked at.
  return found === "unreadable" && !processAlive(pid) ? "ended" : found;
}

/**
 * Signals the group of a command of this session. False when the system refuses: nothing in the group is ours,
 * or, on macOS, all of it has ended and waits to be collected.
 */
export function signalOwnGroup(
  { pid, birth }: { pid: number | undefined; birth: string | undefined },
  signal: NodeJS.Signals,
): boolean {
  if (pid === undefined) return true;
  // While a group has members its number is not given out again, so another process there means that ours is gone.
  if (birth !== undefined && byBirth(birth, pid) === "ended") return true;
  try {
    signalGroup(pid, signal);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EPERM") return false;
    if (code !== "ESRCH") throw error;
  }
  return true;
}

/** Settles when no process of the group is left, or at the latest after `ms`. */
export async function groupEnd(
  pid: number | undefined,
  ms: number,
): Promise<void> {
  const deadline = performance.now() + ms;
  while (pid !== undefined && performance.now() < deadline) {
    try {
      process.kill(-pid, 0);
    } catch {
      // Gone, or, on macOS, ended and waiting to be collected. Windows has no groups.
      return;
    }
    await new Promise<void>((finish) => setTimeout(finish, 10));
  }
}

/** How long the end of a survivor is awaited after SIGKILL. */
const orphanWaitMs = 5000;

/** "gone": it had ended before, and nothing was signalled. "alive": it is there although it was sent SIGKILL. */
export type StopOutcome = "stopped" | "gone" | "unreadable" | "alive";

export async function stopOrphan(record: ProcessRecord): Promise<StopOutcome> {
  const { pid, pgid } = record;
  if (!Number.isInteger(pid) || pid <= 1 || pid !== pgid) return "unreadable";
  const found = await identify(record);
  if (found !== "ours") return found === "ended" ? "gone" : found;
  const ownGroup = Number(await ps("pgid", process.pid));
  const group = Number(await ps("pgid", pid));
  // Without an answer of `ps` both are NaN or 0.
  if (!(ownGroup > 1) || pgid === ownGroup || group !== pgid)
    return "unreadable";
  const signal = (value: NodeJS.Signals) => {
    try {
      process.kill(-pgid, value);
    } catch (error) {
      // Whether a refused signal matters shows at the end: macOS also refuses when all of the group has ended.
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "ESRCH" && code !== "EPERM") throw error;
    }
  };
  signal("SIGTERM");
  await new Promise<void>((resolve) => setTimeout(resolve, 150));
  // A departed leader cannot have its PID reused while its group still exists.
  // If a new process has taken the PID, never send the escalation to it.
  if (processAlive(pid)) {
    const after = await identify(record);
    if (after !== "ours") return after === "ended" ? "stopped" : after;
  }
  signal("SIGKILL");
  await groupEnd(pgid, orphanWaitMs);
  const last = await identify(record);
  // An ended, uncollected process can still answer ps as ours; its empty group proves its end.
  if (last !== "ended" && groupGone(pgid)) return "stopped";
  if (last === "ours") return "alive";
  return last === "ended" ? "stopped" : last;
}

/** An ended, uncollected process answers no question any more, but its empty group proves its end. */
export function groupGone(pgid: number): boolean {
  if (process.platform === "win32") return false;
  try {
    process.kill(-pgid, 0);
    return false;
  } catch {
    return true;
  }
}
