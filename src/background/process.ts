import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import {
  ensurePrivateDir,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";

const exec = promisify(execFile);
export interface ProcessRecord {
  id: string;
  pid: number;
  pgid: number;
  startTime: string;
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

export async function identity(pid: number) {
  const [started, group] = await Promise.all([startTime(pid), ps("pgid", pid)]);
  if (!started || !group) return undefined;
  return { startTime: started, pgid: Number(group) };
}

export async function stopOrphan(record: ProcessRecord): Promise<boolean> {
  if (
    !Number.isInteger(record.pid) ||
    !Number.isInteger(record.pgid) ||
    record.pid <= 1 ||
    record.pgid <= 1 ||
    record.pid !== record.pgid
  )
    return false;
  const ownGroup = Number(await ps("pgid", process.pid));
  const current = await identity(record.pid);
  if (
    !Number.isInteger(ownGroup) ||
    ownGroup <= 1 ||
    record.pgid === ownGroup ||
    !current ||
    current.startTime !== record.startTime ||
    current.pgid !== record.pgid
  )
    return false;
  const signal = (value: NodeJS.Signals) => {
    try {
      process.kill(-record.pgid, value);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  signal("SIGTERM");
  await new Promise<void>((resolve) => setTimeout(resolve, 150));
  // A departed leader cannot have its PID reused while its group still exists.
  // If a new process has taken the PID, never send the escalation to it.
  const after = await startTime(record.pid);
  if (after === undefined || after === record.startTime) signal("SIGKILL");
  return true;
}
