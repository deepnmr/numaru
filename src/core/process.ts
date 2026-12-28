// Who holds something: a pid alone is not enough, because the system hands the number out again.
import { execFile, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { sep } from "node:path";

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other answer means that the process exists but belongs to somebody else.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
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
