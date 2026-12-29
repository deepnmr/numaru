// Files of the runs: `<config>/graph/<session>/<run>/` with the event log, the current record and the results.
// The log is written first. A record that is older than the log is brought up to date from it, so a crash between
// the two writes loses nothing.
import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { withLockSync } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, writePrivateFile } from "../core/private-files.ts";
import { reduce } from "./reduce.ts";
import { runDone, type Run, type RunEvent } from "./types.ts";

export const runName = /^dag_[0-9a-f-]{36}$/;
const lock = { waitMs: 1_000 };

/** A session id as a folder name. */
const folder = (session: string) => session.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128) || "_";

export function createGraphStore(root: string) {
  const dirOf = (session: string, id: string) => {
    if (!runName.test(id)) throw new Error(`not a run id: ${id}`);
    return join(root, folder(session), id);
  };
  const names = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);
  /** The log as events. A last line cut off by a crash is removed. */
  function readLog(dir: string): { events: RunEvent[]; cut: boolean } {
    const path = join(dir, "events.jsonl");
    if (!existsSync(path)) return { events: [], cut: false };
    const raw = readFileSync(path, "utf8");
    const events: RunEvent[] = [];
    let good = 0;
    for (const line of raw.split("\n").slice(0, -1)) {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        break;
      }
      if (!isRecord(event) || event.seq !== events.length + 1) break;
      events.push(event as unknown as RunEvent);
      good += Buffer.byteLength(line) + 1;
    }
    const cut = good < Buffer.byteLength(raw);
    if (cut) truncateSync(path, good);
    return { events, cut };
  }
  function readRecord(dir: string): Run | undefined {
    try {
      const value: unknown = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
      return isRecord(value) && Array.isArray(value.nodes) && typeof value.seq === "number" ? (value as unknown as Run) : undefined;
    } catch {
      return undefined;
    }
  }
  const locked = <T>(dir: string, action: () => T) => withLockSync(join(dir, ".lock"), action, lock);
  function current(dir: string): Run | undefined {
    const saved = readRecord(dir);
    const { events, cut } = readLog(dir);
    let run = saved && saved.seq <= events.length ? saved : undefined;
    for (const event of events.slice(run?.seq ?? 0)) run = reduce(run, event);
    if (run && cut) run.diagnostics = [...run.diagnostics, { kind: "journal_recovered", message: "The end of the log was damaged and was cut off.", at: new Date().toISOString() }];
    return run;
  }
  function load(session: string, id: string): Run | undefined {
    const dir = dirOf(session, id);
    if (!existsSync(dir)) return undefined;
    return locked(dir, () => current(dir));
  }
  return {
    load,
    /**
     * Takes a run for this process unless `busy` says another one holds it. Both are decided under the lock of the run,
     * on its latest record, so two processes cannot both take it.
     */
    take(session: string, id: string, busy: (run: Run) => boolean, holder: Pick<Run, "holder" | "holderMark">): { run: Run | undefined; busy: boolean } {
      const dir = dirOf(session, id);
      if (!existsSync(dir)) return { run: undefined, busy: false };
      return locked(dir, () => {
        const run = current(dir);
        if (!run || busy(run)) return { run, busy: run !== undefined };
        const taken = { ...run, ...holder };
        writePrivateFile(join(dir, "run.json"), `${JSON.stringify(taken)}\n`);
        return { run: taken, busy: false };
      });
    },
    list: (session: string): Run[] =>
      names(join(root, folder(session))).flatMap((id) => {
        if (!runName.test(id)) return [];
        try {
          return load(session, id) ?? [];
        } catch {
          return [];
        }
      }),
    append(run: Run, event: RunEvent): void {
      const dir = ensurePrivateDir(dirOf(run.session, run.id));
      locked(dir, () => {
        appendFileSync(join(dir, "events.jsonl"), `${JSON.stringify(event)}\n`, { mode: 0o600 });
        writePrivateFile(join(dir, "run.json"), `${JSON.stringify(run)}\n`);
      });
    },
    events(session: string, id: string): RunEvent[] {
      const dir = dirOf(session, id);
      return locked(dir, () => readLog(dir).events);
    },
    resultPath: (run: Run, node: string) => join(dirOf(run.session, run.id), "results", `${node}.txt`),
    writeResult(run: Run, node: string, text: string): void {
      writePrivateFile(join(dirOf(run.session, run.id), "results", `${node}.txt`), text);
    },
    /** True when another session has a run with this id. */
    elsewhere: (id: string) => runName.test(id) && names(root).some((session) => existsSync(join(root, session, id))),
    /** Hands a run to another session, with everything that belongs to it. */
    move(run: Run, session: string): void {
      ensurePrivateDir(join(root, folder(session)));
      renameSync(dirOf(run.session, run.id), dirOf(session, run.id));
    },
    /** Removes finished runs after the given time, and unfinished ones nobody came back to after four times as long. */
    sweep(days: number): number {
      const age = days * 24 * 60 * 60 * 1000;
      let removed = 0;
      for (const session of names(root))
        for (const id of names(join(root, session))) {
          const dir = join(root, session, id);
          if (!runName.test(id)) continue;
          try {
            const quiet = Date.now() - statSync(join(dir, "events.jsonl")).mtimeMs;
            if (quiet < age) continue;
            const run = readRecord(dir);
            if (run && !runDone(run.status) && quiet < age * 4) continue;
            rmSync(dir, { recursive: true, force: true });
            removed++;
          } catch {
            // Being written or removed by another process.
          }
        }
      return removed;
    },
  };
}
export type GraphStore = ReturnType<typeof createGraphStore>;
