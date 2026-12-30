// Who holds something: a pid alone is not enough, because the system hands the number out again.
import { execFile, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other answer means that the process exists but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * Signals a child that was started detached, and everything it started. Windows has neither process groups nor
 * signals: there the whole tree is ended, whichever signal is named. A process that is gone throws ESRCH, one
 * that could not be ended EPERM.
 */
export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  if (process.platform !== "win32") {
    process.kill(-pid, signal);
    return;
  }
  // By its full path: Windows looks for a bare name in the working folder first, and that is the project.
  const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
  const { status } = spawnSync(taskkill, ["/pid", String(pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
  // taskkill answers 128 when there is no such process.
  if (status === 128) throw Object.assign(new Error(`kill ESRCH: ${pid}`), { code: "ESRCH" });
  if (status !== 0) throw Object.assign(new Error(`taskkill could not end ${pid}`), { code: "EPERM" });
}

/** Asked in one language and time zone, so that two processes write the same moment the same way. */
const question = (pid: number) => ["-o", "lstart=", "-p", String(pid)];
const language = () => ({ ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" });
function seconds(answer: string): number | null {
  const at = Date.parse(`${answer.trim()} UTC`);
  return Number.isNaN(at) ? null : at / 1000;
}

/** Start time of a process in seconds, or null when the system does not tell. */
export function startOf(pid: number): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((done) => {
    execFile("ps", question(pid), { env: language(), timeout: 5000 }, (error, stdout) => {
      const at = error ? null : seconds(stdout);
      done(at === null ? null : String(at));
    });
  });
}
export function startOfSync(pid: number): number | null {
  if (process.platform === "win32") return null;
  const { status, stdout } = spawnSync("ps", question(pid), { env: language(), timeout: 2000, encoding: "utf8" });
  return status === 0 ? seconds(stdout) : null;
}

/** On Linux `ps` works the time out from the running clock, so the same process can move by a second. */
const sameSecond = (one: number, other: number) => Math.abs(one - other) <= 2;

/** True only when the holder is certainly gone. In doubt it counts as alive: its work must not be done twice. */
export async function gone({ pid, started }: { pid: number; started: string | null }): Promise<boolean> {
  if (!processAlive(pid)) return true;
  if (started === null) return false;
  const present = await startOf(pid);
  return present !== null && !sameSecond(Number(present), Number(started));
}

/** Who has work in hand, as it is written into a record that several processes read. */
export interface Held {
  pid: number;
  /** From `ownMark`. Counts only for the pid it names: an older version changes the pid and leaves the mark. */
  mark?: string | undefined;
  /** When the holder last wrote the record, in milliseconds. Used when there is no mark. */
  writtenAt?: number | undefined;
}
let mark: string | undefined;
/** This process, so that another one that later gets the same pid is not taken for it. */
export const ownMark = (): string => (mark ??= `${process.pid} ${birthOf(process.pid) ?? "-"}`);

/** A comparison may start a program, and holders are looked at every second. */
const comparedMs = 10_000;
const compared = new Map<string, number>();
/** Whether another live process has it in hand. In doubt yes: its work must not be done twice. */
export function heldElsewhere({ pid, mark: written, writtenAt }: Held): boolean {
  if (pid === process.pid || !processAlive(pid)) return false;
  const key = `${pid} ${written} ${writtenAt}`;
  if ((compared.get(key) ?? 0) > Date.now()) return true;
  const [marked, birth] = written?.split(" ") ?? [];
  let same = true;
  if (marked === String(pid) && birth && birth !== "-") {
    const present = birthOf(pid);
    same = present === undefined || !differentBirth(birth, present);
  } else if (writtenAt !== undefined) {
    // A process that began well after the record was written cannot have written it.
    const began = startOfSync(pid);
    same = began === null || began * 1000 <= writtenAt + 60_000;
  }
  if (same) {
    if (compared.size > 100) compared.clear();
    compared.set(key, Date.now() + comparedMs);
  }
  return same;
}

let boot: string | undefined;
/** A word that tells two processes with the same pid apart. Undefined when the system does not tell. */
export function birthOf(pid: number): string | undefined {
  if (process.platform === "linux")
    try {
      boot ??= readFileSync("/proc/sys/kernel/random/boot_id", "utf8").slice(0, 8);
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // The program name in brackets may hold spaces; field 22 is the start in clock ticks since boot.
      const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      return ticks ? `boot:${boot}:${ticks}` : undefined;
    } catch {
      return undefined;
    }
  const at = startOfSync(pid);
  return at === null ? undefined : `ps:${at}`;
}
/** Only two answers of the same kind can contradict each other. */
export function differentBirth(one: string, other: string): boolean {
  const [kind, moment] = [one.slice(0, one.indexOf(":")), Number(one.slice(one.indexOf(":") + 1))];
  if (kind !== other.slice(0, other.indexOf(":"))) return false;
  return kind === "ps" ? !sameSecond(moment, Number(other.slice(3))) : one !== other;
}

/** Whether a program of this name works in the folder or below it. Undefined when the system does not tell. */
export function programIn(name: string, folder: string): boolean | undefined {
  const root = realpathSync(folder);
  const inside = (path: string) => path === root || path.startsWith(`${root}${sep}`);
  if (process.platform === "linux")
    return readdirSync("/proc").some((pid) => {
      if (!/^\d+$/.test(pid)) return false;
      try {
        return readFileSync(`/proc/${pid}/comm`, "utf8").startsWith(name) && inside(readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        // It has ended, or it is the process of another user, who cannot enter a private folder.
        return false;
      }
    });
  if (process.platform !== "darwin") return undefined;
  const { error, signal, stdout, stderr } = spawnSync("/usr/sbin/lsof", ["-a", "-c", name, "-d", "cwd", "-Fn"], { timeout: 5000, encoding: "utf8" });
  // It ends with 1 both when nothing was found and when it failed; only a failure has something to say.
  if (error || signal || (!stdout && stderr.trim())) return undefined;
  return stdout.split("\n").some((line) => line.startsWith("n") && inside(line.slice(1)));
}
