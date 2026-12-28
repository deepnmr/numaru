// Who holds something: a pid alone is not enough, because the system hands the number out again.
import { execFile } from "node:child_process";
import { processAlive } from "../core/lock.ts";
import { isRecord } from "../core/private-files.ts";

export interface Holder {
  pid: number;
  /** Start time of the process, or null when the system does not tell. */
  started: string | null;
  instance: string;
}

/** Asked in one language and time zone, so that two processes write the same moment the same way. */
export function startOf(pid: number): Promise<string | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((done) => {
    execFile("ps", ["-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" }, timeout: 5000 }, (error, stdout) => {
      const at = error ? Number.NaN : Date.parse(`${stdout.trim()} UTC`);
      done(Number.isNaN(at) ? null : String(at / 1000));
    });
  });
}

/** True only when the holder is certainly gone. In doubt it counts as alive: its work must not be done twice. */
export async function gone({ pid, started }: Pick<Holder, "pid" | "started">): Promise<boolean> {
  if (!processAlive(pid)) return true;
  if (started === null) return false;
  const present = await startOf(pid);
  return present !== null && present !== started;
}

export function readHolder(value: string | null): Holder | undefined {
  if (value === null) return undefined;
  const parsed: unknown = JSON.parse(value);
  return isRecord(parsed) && typeof parsed.pid === "number" ? (parsed as unknown as Holder) : undefined;
}
