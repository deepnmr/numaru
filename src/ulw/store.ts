// Files of a run: one folder per session, one JSON state, one append-only ledger, one lock for both.
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";

export class UlwError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** A session id as a folder name, or undefined when nothing usable is left. */
export function folderName(id: string | undefined): string | undefined {
  const name = (id ?? "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  return name || undefined;
}

/** Creates `.numaru/...` below the project. No step of the way may be a link. */
export function projectDir(cwd: string, ...parts: string[]): string {
  let dir = cwd;
  for (const part of [".numaru", ...parts]) {
    dir = join(dir, part);
    if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
    if (lstatSync(dir).isSymbolicLink()) throw new UlwError("ULW_PATH_INVALID", `Not a plain folder: ${dir}`);
  }
  return ensurePrivateDir(dir);
}

const lockWaitMs = 10_000;
const lockStaleMs = 30_000;

function abandoned(path: string): boolean {
  try {
    if (Date.now() - statSync(path).mtimeMs > lockStaleMs) return true;
    const pid = Number(readFileSync(path, "utf8").split(" ")[0]);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** Runs a short change while no other process can change the same folder. */
export async function locked<T>(dir: string, change: () => T): Promise<T> {
  const path = join(dir, ".lock");
  const mark = `${process.pid} ${randomUUID()}`;
  const until = Date.now() + lockWaitMs;
  for (;;) {
    try {
      writeFileSync(path, mark, { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (abandoned(path)) {
      const away = `${path}.${randomUUID()}`;
      try {
        renameSync(path, away);
        rmSync(away, { force: true });
      } catch {
        // Another process cleared it first.
      }
      continue;
    }
    if (Date.now() > until)
      throw new UlwError("ULW_LOCK_TIMEOUT", `Another live process has held ${path} for more than 10 seconds. Try again; do not delete the lock.`);
    await new Promise((done) => setTimeout(done, 25));
  }
  try {
    return change();
  } finally {
    if (existsSync(path) && readFileSync(path, "utf8") === mark) rmSync(path);
  }
}

/** Ledger lines first, state second: a line of a state that was never written is dropped on the next change. */
export function writeState(
  dir: string,
  file: string,
  state: { revision: number },
  entries: readonly object[],
): void {
  const ledger = join(dir, "ledger.jsonl");
  const known = state.revision;
  if (existsSync(ledger)) {
    if (lstatSync(ledger).isSymbolicLink()) throw new UlwError("ULW_PATH_INVALID", "The ledger must not be a link.");
    const lines = readFileSync(ledger, "utf8").split("\n").filter(Boolean);
    const kept = lines.filter((line) => {
      try {
        return (JSON.parse(line) as { revision?: number }).revision! <= known;
      } catch {
        return false;
      }
    });
    if (kept.length !== lines.length) writePrivateFile(ledger, kept.map((line) => `${line}\n`).join(""));
  }
  state.revision = known + 1;
  if (entries.length > 0)
    appendFileSync(
      ledger,
      entries.map((entry) => `${JSON.stringify({ revision: state.revision, ...entry })}\n`).join(""),
      { mode: 0o600 },
    );
  writePrivateFile(join(dir, file), `${JSON.stringify(state, null, 2)}\n`);
}
