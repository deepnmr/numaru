// What the background jobs keep under runtime/ is not kept for ever. The record of a conversation goes when it lay
// idle after everything in it was reflected on and its facts were taken; one nothing was reflected on stays unless the
// person allows otherwise. Results of old runs go after a month, and /doctor tells when runtime/ grows large.
import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { LockTimeout, tryLock } from "../core/lock.ts";
import { isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { FactsQueue } from "./facts.ts";
import { conversations, Journal } from "./journal.ts";
import { Repo } from "./repo.ts";
import { Schedule } from "./schedule.ts";

export interface RuntimeLimits {
  retentionDays: number;
  abandonedJournalDays: number;
  discardUnreflectedJournals: boolean;
  completionsDays: number;
  passBudgetMs: number;
  /** 0 sets no limit. */
  maxBytes: number;
}
const dayMs = 86_400_000;
export const passEveryMs = 12 * 3_600_000;
const sweepEveryMs = 7 * dayMs;
const sweepIdentities = 25;
const sweepSliceMs = 30_000;
const warnShare = 0.8;
const pause = () => new Promise<void>((done) => setImmediate(done));

type Kind = "reflected" | "partly" | "never";
const removable = (verdict: string): verdict is Kind => verdict === "reflected" || verdict === "partly" || verdict === "never";
export type Kept = "live" | "reserved" | "recent" | "pruned" | "pending-compaction" | "unreflected-kept" | "reflection-failing" | "facts-pending" | "busy" | "unreadable";

/** Limits under which nothing goes that either of the two would keep. */
export const widest = (a: RuntimeLimits, b: RuntimeLimits): RuntimeLimits => ({
  ...a,
  retentionDays: Math.max(a.retentionDays, b.retentionDays),
  abandonedJournalDays: Math.max(a.abandonedJournalDays, b.abandonedJournalDays),
  discardUnreflectedJournals: a.discardUnreflectedJournals && b.discardUnreflectedJournals,
  completionsDays: Math.max(a.completionsDays, b.completionsDays),
});

/** Whether automatic reflection works: only then may a record go that nothing was reflected on. */
export function reflectionWorks(repo: Repo, enabled: boolean): boolean {
  if (!enabled) return true;
  const schedule = new Schedule(repo);
  if (schedule.state().park.parkedAt) return false;
  let success = 0;
  let failure = 0;
  const dir = join(schedule.dir, "results");
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    let saved: unknown;
    try {
      saved = readJsonFile(join(dir, name));
    } catch {
      continue;
    }
    const at = isRecord(saved) ? Date.parse(String(saved.finishedAt)) : NaN;
    if (Number.isNaN(at) || !isRecord(saved)) continue;
    if (saved.outcome === "merged" || saved.outcome === "no_changes") success = Math.max(success, at);
    else failure = Math.max(failure, at);
  }
  return failure === 0 || success >= failure;
}

/** The newest change in the folder of a record. Under its lock the lock file is the pass's own, and so is the change of the folder. */
const newest = (dir: string, holding: boolean) =>
  Math.max(holding ? 0 : lstatSync(dir).mtimeMs, ...readdirSync(dir).filter((name) => !holding || name !== "lock").map((name) => lstatSync(join(dir, name)).mtimeMs));

function judge(journal: Journal, limits: RuntimeLimits, now: number, works: boolean, holding = false): Kind | Kept {
  const mark = journal.mark();
  if (mark.pruned || !existsSync(journal.transcript)) return "pruned";
  const rows = journal.rows().length;
  const kind: Kind = mark.reflected >= rows ? "reflected" : mark.reflected > 0 ? "partly" : "never";
  if (kind === "reflected" && mark.pendingCompaction) return "pending-compaction";
  if (kind !== "reflected" && !limits.discardUnreflectedJournals) return "unreflected-kept";
  if (kind !== "reflected" && !works) return "reflection-failing";
  const days = kind === "reflected" ? limits.retentionDays : limits.abandonedJournalDays;
  return now - newest(journal.dir, holding) < days * dayMs ? "recent" : kind;
}

/** Removes the transcript of one conversation when every check holds, also after taking its lock. */
function prune(repo: Repo, name: string, limits: RuntimeLimits, now: number, works: boolean): Kind | Kept {
  const journal = new Journal(repo.runtime, name);
  let outcome = judge(journal, limits, now, works);
  if (!removable(outcome)) return outcome;
  try {
    outcome = journal.locked(() => {
      const kind = judge(journal, limits, now, works, true);
      if (!removable(kind)) return kind;
      const gone = new FactsQueue(repo).letGo(journal, () => {
        const rows = journal.rows();
        const through = rows[Math.min(journal.mark().reflected, rows.length) - 1]?.line;
        rmSync(journal.transcript, { force: true });
        // Nothing was reflected on: the record starts again as it was, which is no record at all.
        if (kind === "never") rmSync(join(journal.dir, "state.json"), { force: true });
        else journal.writeMark({ pruned: { at: new Date(now).toISOString(), through } });
      });
      return gone ? kind : "facts-pending";
    });
  } catch (error) {
    if (error instanceof LockTimeout) return "busy";
    return "unreadable";
  }
  if (outcome === "never")
    try {
      rmdirSync(journal.dir);
    } catch {
      // A session wrote into it meanwhile; it stays.
    }
  return outcome;
}

const stateFile = (repo: Repo) => join(repo.runtime, "retention.json");
const savedState = (file: string): { cursor?: string; at?: number } => {
  try {
    const saved = readJsonFile(file);
    return isRecord(saved) ? { ...(typeof saved.cursor === "string" ? { cursor: saved.cursor } : {}), ...(typeof saved.at === "number" ? { at: saved.at } : {}) } : {};
  } catch {
    return {};
  }
};
/** Twice a day at most, unless the last pass ran out of time and left a place to go on from. */
export function retentionDue(repo: Repo, now = Date.now()): boolean {
  const { cursor, at } = savedState(stateFile(repo));
  return cursor !== undefined || at === undefined || now - at >= passEveryMs;
}

export interface RetainOptions {
  now?: number;
  /** The conversation of the session that runs the pass. */
  live?: string;
  reflectionEnabled: boolean;
  /** When the pass stops and leaves a place to go on from. */
  deadline: number;
  signal?: AbortSignal;
}
/** One pass over the records of one memory. */
export async function retain(repo: Repo, limits: RuntimeLimits, options: RetainOptions): Promise<{ removed: string[]; kept: Record<string, Kept>; finished: boolean }> {
  const now = options.now ?? Date.now();
  const file = stateFile(repo);
  const { cursor } = savedState(file);
  const works = reflectionWorks(repo, options.reflectionEnabled);
  const { active, pending } = new Schedule(repo).state();
  // Those parts are read by a job that runs or waits.
  const reserved = new Set([...(active?.request.parts ?? []), ...(pending?.request.parts ?? [])].map((part) => new Journal(repo.runtime, part.conversation).dir));
  const live = options.live === undefined ? undefined : new Journal(repo.runtime, options.live).dir;
  const result = { removed: [] as string[], kept: {} as Record<string, Kept>, finished: false };
  let last = cursor;
  for (const name of conversations(repo.runtime).filter((item) => cursor === undefined || item > cursor)) {
    if (options.signal?.aborted) return result;
    if (Date.now() >= options.deadline) {
      writePrivateFile(file, `${JSON.stringify({ ...savedState(file), cursor: last })}\n`);
      return result;
    }
    const dir = join(repo.runtime, "transcripts", name);
    const outcome = dir === live ? "live" : reserved.has(dir) ? "reserved" : prune(repo, name, limits, now, works);
    if (removable(outcome)) result.removed.push(name);
    else result.kept[name] = outcome;
    last = name;
    await pause();
  }
  dropResults(repo, limits, now);
  writePrivateFile(file, `${JSON.stringify({ at: now })}\n`);
  result.finished = true;
  return result;
}
/** Results of runs that somebody was told about, older than the limit. */
function dropResults(repo: Repo, limits: RuntimeLimits, now: number): void {
  const dir = join(new Schedule(repo).dir, "results");
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    let saved: unknown;
    try {
      saved = readJsonFile(join(dir, name));
    } catch {
      continue;
    }
    if (isRecord(saved) && saved.seen === true && now - Date.parse(String(saved.finishedAt)) > limits.completionsDays * dayMs) rmSync(join(dir, name), { force: true });
  }
}

/**
 * One slice of the round over every memory on this computer: those no session opens again keep their backlog too.
 * At most once a week, 25 memories and 30 seconds a slice, and the next slice goes on where this one stopped.
 */
export async function sweepHost(
  configRoot: string,
  options: { hosted: ReadonlySet<string>; limits: RuntimeLimits; own?: ReadonlyMap<string, RuntimeLimits>; now?: number; signal?: AbortSignal },
): Promise<string[]> {
  const root = join(configRoot, "memory");
  const agents = join(root, "agents");
  if (!existsSync(agents)) return [];
  const release = tryLock(join(root, "runtime-sweep.lock"));
  if (!release) return [];
  try {
    const now = options.now ?? Date.now();
    const file = join(root, "runtime-sweep.json");
    const saved = readJsonFile(file);
    const cursor = isRecord(saved) && typeof saved.cursor === "string" ? saved.cursor : undefined;
    const completedAt = isRecord(saved) && typeof saved.completedAt === "number" ? saved.completedAt : undefined;
    if (cursor === undefined && completedAt !== undefined && now - completedAt < sweepEveryMs) return [];
    const until = Date.now() + sweepSliceMs;
    const visited: string[] = [];
    const names = readdirSync(agents)
      .filter((name) => !name.startsWith(".") && existsSync(join(agents, name, "runtime")))
      .sort()
      .filter((name) => cursor === undefined || name > cursor);
    for (const id of names) {
      if (options.signal?.aborted) return visited;
      if (visited.length >= sweepIdentities || Date.now() >= until) {
        writePrivateFile(file, `${JSON.stringify({ cursor: visited.at(-1) ?? cursor, ...(completedAt === undefined ? {} : { completedAt }) })}\n`);
        return visited;
      }
      visited.push(id);
      const repo = new Repo(configRoot, id);
      // A session of this process looks after its own; one without a repository is dropped as a whole elsewhere.
      if (options.hosted.has(id) || !repo.exists()) continue;
      const limits = options.own?.get(id) ?? options.limits;
      if (retentionDue(repo, now)) await retain(repo, limits, { now, reflectionEnabled: true, deadline: Math.min(until, Date.now() + limits.passBudgetMs), ...(options.signal ? { signal: options.signal } : {}) });
      repo.maintain(now);
    }
    writePrivateFile(file, `${JSON.stringify({ completedAt: now })}\n`);
    return visited;
  } finally {
    release();
  }
}

/** Bytes as `du` counts them: the blocks a file takes where the system says so. */
const charged = (path: string) => {
  const info = lstatSync(path);
  return info.blocks > 0 || info.size === 0 ? info.blocks * 512 : info.size;
};
export function runtimeSize(runtime: string): { bytes: number; stores: { store: string; bytes: number }[] } {
  const total = (path: string): number => {
    let bytes = 0;
    try {
      bytes = charged(path);
      if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) bytes += total(join(path, name));
    } catch {
      // Gone while it was counted.
    }
    return bytes;
  };
  const stores: { store: string; bytes: number }[] = [];
  for (const name of existsSync(runtime) ? readdirSync(runtime) : []) {
    const path = join(runtime, name);
    if (name === "reflection" && lstatSync(path).isDirectory()) for (const inner of readdirSync(path)) stores.push({ store: `${name}/${inner}`, bytes: total(join(path, inner)) });
    else stores.push({ store: name, bytes: total(path) });
  }
  stores.sort((a, b) => b.bytes - a.bytes);
  return { bytes: stores.reduce((sum, store) => sum + store.bytes, 0), stores };
}
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unit = 0;
  for (; value >= 1024 && unit < units.length - 1; unit++) value /= 1024;
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}

/** The line of /doctor: a warning from 80% of the limit on. */
export function runtimeCheck(runtime: string, limits: RuntimeLimits): { status: "OK" | "WARN"; message: string } {
  const { bytes, stores } = runtimeSize(runtime);
  const capped = limits.maxBytes > 0;
  const warn = capped && bytes >= limits.maxBytes * warnShare;
  const largest = stores.slice(0, 3).map((store) => `${store.store} ${formatBytes(store.bytes)}`).join(", ");
  return {
    status: warn ? "WARN" : "OK",
    message: [
      `runtime/ holds ${formatBytes(bytes)} (${capped ? `${Math.floor((bytes / limits.maxBytes) * 100)}% of ${formatBytes(limits.maxBytes)}` : "no limit"})`,
      ...(largest ? [`largest: ${largest}`] : []),
      ...(warn
        ? [
            `records of conversations go ${limits.retentionDays} idle days after they were reflected on${limits.discardUnreflectedJournals ? `, the others after ${limits.abandonedJournalDays}` : "; those nothing was reflected on stay unless memory.runtime.discardUnreflectedJournals is on"}`,
            "raise memory.runtime.maxBytes, or set it to 0, to keep more",
          ]
        : []),
    ].join("; "),
  };
}
