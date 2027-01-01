// Decides when a background job over the memory runs. One runs at a time, one more can wait, and after repeated
// failures the automatic ones pause. The state is on disk, so every session sees the same.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { withLockSync } from "../core/lock.ts";
import { processAlive } from "../core/process.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { Journal, maxPayload, rowBytes, type Window } from "./journal.ts";
import { readMisses, systemTree, writeMisses, type Miss } from "./misses.ts";
import type { Repo } from "./repo.ts";

export type Trigger = "steps" | "compaction" | "manual" | "dream";
export type Origin = "manual" | "idle" | "shutdown" | "pressure";
export type Outcome = "merged" | "no_changes" | "parent_dirty" | "merge_conflict" | "dirty_uncommitted" | "failed" | "timed_out";
export type Part = Omit<Window, "rows"> & { bytes: number };
export interface Request {
  trigger: Trigger;
  origin?: Origin;
  parts: Part[];
  focus?: string;
  /** The only file a dream may change. */
  target?: string;
}
export interface Run {
  id: string;
  request: Request;
  reservedAt: string;
  /** Session that starts the job, then the supervisor that carries it. */
  launcher: number;
  supervisor?: number;
  deadlineAt?: number;
}
export interface JobFailure {
  reason: string;
  detail: string;
  retryable: boolean;
}
export interface Park {
  streak: number;
  last?: JobFailure & { run: string; at: string };
  parkedAt?: string;
  probedAt?: string;
}
interface State {
  active?: Run;
  pending?: { request: Request; queuedAt?: string };
  park: Park;
  /** Highest number given to a run. */
  count: number;
}
/** Whether dreams nobody asked for may go on; "hold" when the settings cannot tell. */
export type DreamSwitch = "on" | "off" | "hold";
export interface TriggerSettings {
  stepCount: number;
  onCompaction: boolean;
  /** Left out: on. */
  dreams?: DreamSwitch;
}
export type Reserved =
  | { status: "active"; run: Run }
  | { status: "pending" }
  | { status: "parked"; nextProbeAt: string }
  /** Only a dream for the size of system/ gets these two: it never waits in line, and never runs twice on one tree. */
  | { status: "busy" }
  | { status: "unchanged_system" };

const probeMs = 6 * 3_600_000;
const staleQueueMs = 24 * 3_600_000;
const parkAfter = { lasting: 3, passing: 6 };
const maxPendingParts = 32;
const maxPendingBytes = 4 * 1024 * 1024;

const weight = ({ trigger, origin }: Request): number =>
  trigger === "dream" ? { idle: 1.5, pressure: 1.5, shutdown: 2.5, manual: 3 }[origin ?? "manual"] : { steps: 1, compaction: 2, manual: 3 }[trigger];
export const automatic = ({ trigger, origin }: Request): boolean => trigger !== "manual" && !(trigger === "dream" && origin === "manual");
/** What keeps this request from going on now: only dreams nobody asked for can be turned off. */
export const stopFor = (request: Request, { dreams = "on" }: TriggerSettings): "off" | "hold" | undefined =>
  request.trigger === "dream" && automatic(request) && dreams !== "on" ? dreams : undefined;
export const partOf = ({ rows, ...window }: Window): Part => ({ ...window, bytes: rows.reduce((sum, row) => sum + rowBytes(row), 0) });

/** Two waiting requests become one: the stronger one gives the kind, both give their conversations. */
export function merge(older: Request, newer: Request): Request {
  const lead = weight(newer) >= weight(older) ? newer : older;
  let parts = [...new Map([...older.parts, ...newer.parts].map((part) => [part.conversation, part])).values()];
  // Too much: the first ones go. Their journals still say what is open, so a later run takes them.
  while (parts.length > 1 && (parts.length > maxPendingParts || parts.reduce((sum, part) => sum + part.bytes, 0) > maxPendingBytes)) parts = parts.slice(1);
  return { ...lead, parts };
}

export class Schedule {
  repo: Repo;
  dir: string;
  constructor(repo: Repo) {
    this.repo = repo;
    this.dir = join(repo.runtime, "reflection");
  }
  state(): State {
    const saved = readJsonFile(join(this.dir, "state.json"));
    return isRecord(saved) && isRecord(saved.park) ? (saved as unknown as State) : { park: { streak: 0 }, count: 0 };
  }
  private change<T>(run: (state: State) => T): T {
    ensurePrivateDir(this.dir);
    return withLockSync(
      join(this.dir, "lock"),
      () => {
        const state = this.state();
        const result = run(state);
        writePrivateFile(join(this.dir, "state.json"), `${JSON.stringify(state)}\n`);
        return result;
      },
      { waitMs: 5000 },
    );
  }

  /** What the end of a turn calls for, if anything. */
  due(journal: Journal, settings: TriggerSettings, now = Date.now()): Request | undefined {
    const mark = journal.mark();
    if (mark.nextAt !== undefined && now < Date.parse(mark.nextAt)) return undefined;
    const { active, pending } = this.state();
    const has = (trigger: Trigger) => active?.request.trigger === trigger || pending?.request.trigger === trigger;
    const make = (trigger: Trigger): Request | undefined => {
      const window = journal.window();
      return window && { trigger, parts: [partOf(window)] };
    };
    if (settings.onCompaction && mark.pendingCompaction && !has("compaction")) return make("compaction");
    if (has("steps")) return undefined;
    const { steps, bytes } = journal.backlog();
    // A few very long answers fill a job long before the number of steps is reached.
    return (settings.stepCount > 0 && steps >= settings.stepCount) || bytes >= maxPayload ? make("steps") : undefined;
  }

  nextProbe(park = this.state().park): string | undefined {
    return park.parkedAt === undefined ? undefined : new Date(Date.parse(park.probedAt ?? park.parkedAt) + probeMs).toISOString();
  }
  reserve(request: Request, now = Date.now()): Reserved {
    const pressure = request.trigger === "dream" && request.origin === "pressure";
    return this.change((state): Reserved => {
      if (pressure && (state.active || state.pending)) return { status: "busy" };
      const probe = automatic(request) ? this.nextProbe(state.park) : undefined;
      if (probe !== undefined && now < Date.parse(probe)) return { status: "parked", nextProbeAt: probe };
      if (pressure && this.missedBefore()) return { status: "unchanged_system" };
      if (state.active) {
        state.pending = { request: state.pending ? merge(state.pending.request, request) : request, queuedAt: new Date(now).toISOString() };
        return { status: "pending" };
      }
      if (probe !== undefined) state.park.probedAt = new Date(now).toISOString();
      return { status: "active", run: this.start(state, request, now) };
    });
  }
  private missedBefore(): boolean {
    const misses = readMisses(this.repo.runtime);
    const head = misses.length > 0 ? this.repo.head() : undefined;
    const tree = head && systemTree(this.repo, head);
    return misses.some((miss) => miss.tree === tree);
  }
  /** Remembers that a dream left system/ too large. The same tree has one record, the newest. */
  missed(miss: Miss): void {
    this.change(() => {
      const misses = readMisses(this.repo.runtime);
      const told = misses.some((item) => item.tree === miss.tree && item.told);
      writeMisses(this.repo.runtime, [...misses.filter((item) => item.tree !== miss.tree), { ...miss, ...(told ? { told } : {}) }]);
    });
  }
  /** The size a dream left behind that the person was not told yet, if system/ is still that tree. It counts as told from now on. */
  untold(): Miss | undefined {
    if (readMisses(this.repo.runtime).every((miss) => miss.told)) return undefined;
    return this.change(() => {
      const misses = readMisses(this.repo.runtime);
      const head = this.repo.head();
      const tree = head && systemTree(this.repo, head);
      const found = misses.find((miss) => miss.tree === tree && !miss.told);
      if (found) writeMisses(this.repo.runtime, misses.map((miss) => (miss === found ? { ...miss, told: true } : miss)));
      return found;
    });
  }
  private start(state: State, request: Request, now: number): Run {
    // A count that was lost must not give a new run the id, and so the folder, of an earlier one.
    const used = ["runs", "results"].flatMap((folder) => (existsSync(join(this.dir, folder)) ? readdirSync(join(this.dir, folder)) : [])).map((name) => parseInt(name.slice(4)) || 0);
    state.count = Math.max(state.count, ...used) + 1;
    state.active = { id: `run-${state.count}`, request, reservedAt: new Date(now).toISOString(), launcher: process.pid };
    return state.active;
  }
  /**
   * A waiting request whose holder is gone must not start days later. It is set aside after a day: with no run, a day
   * after it was queued; behind a run whose processes are gone, a day after that run's time was up. The journals
   * still hold what it was about, so later turns ask again for what is due.
   */
  dropStale(now = Date.now()): boolean {
    return this.change((state) => {
      const { active, pending } = state;
      const queuedAt = Date.parse(pending?.queuedAt ?? "");
      if (!pending || Number.isNaN(queuedAt)) return false;
      const gone = active && !processAlive(active.launcher) && (active.supervisor === undefined || !processAlive(active.supervisor));
      const endedAt = active ? Math.max(Date.parse(active.reservedAt) + 60_000, active.deadlineAt ?? 0) : queuedAt;
      if (active ? !gone || now - endedAt <= staleQueueMs : now - queuedAt <= staleQueueMs) return false;
      writePrivateFile(join(this.dir, `set-aside-${now}.json`), `${JSON.stringify(pending)}\n`);
      delete state.pending;
      return true;
    });
  }
  carried(id: string, supervisor: number, deadlineAt: number): void {
    this.change(({ active }) => {
      if (active?.id === id) Object.assign(active, { supervisor, deadlineAt });
    });
  }
  /** Books the end of a run, and returns the waiting one when it is still wanted. `nothingKept`: every change was refused, which says neither that jobs work nor that they fail. `putBackAt`: the commit the notes stood at when a dream had changes put back. */
  complete(id: string, outcome: Outcome, failure: JobFailure | undefined, settings: TriggerSettings, now = Date.now(), nothingKept = false, putBackAt?: string): { next: Run | undefined; parkedNow: boolean } {
    const good = outcome === "merged" || outcome === "no_changes";
    return this.change((state) => {
      const run = state.active;
      if (run?.id !== id) return { next: undefined, parkedNow: false };
      const { request } = run;
      for (const part of request.parts) {
        const journal = new Journal(this.repo.runtime, part.conversation);
        if (good) {
          journal.finish(part);
          if (request.trigger === "compaction") journal.setMark({ pendingCompaction: false });
        } else if (request.trigger === "steps" || request.trigger === "compaction") journal.failed(now);
      }
      if (good && request.trigger === "dream")
        writePrivateFile(join(this.repo.runtime, "dream.json"), `${JSON.stringify({ lastDreamAt: new Date(now).toISOString(), lastRun: id, ...(putBackAt ? { putBackAt } : {}) })}\n`);
      const wasParked = state.park.parkedAt !== undefined;
      if (good) state.park = nothingKept ? state.park : { streak: 0 };
      else {
        const at = new Date(now).toISOString();
        state.park.streak++;
        if (failure) state.park.last = { ...failure, run: id, at };
        if (!wasParked && state.park.streak >= (failure?.retryable === false ? parkAfter.lasting : parkAfter.passing)) state.park.parkedAt = at;
      }
      delete state.active;
      return { next: this.promote(state, settings, now), parkedNow: !wasParked && state.park.parkedAt !== undefined };
    });
  }
  /**
   * Takes a run off the books as if it had never been asked for, and returns the waiting one when it is still wanted.
   * Its conversations stay open for a later run, and it counts neither as a dream nor as a failure.
   */
  discard(id: string, settings: TriggerSettings, now = Date.now()): Run | undefined {
    return this.change((state) => {
      if (state.active?.id !== id) return undefined;
      delete state.active;
      return this.promote(state, settings, now);
    });
  }
  /** Looks at the waiting request again: a dream that was turned off goes, and one that was on hold starts once it may. */
  review(settings: TriggerSettings, now = Date.now()): Run | undefined {
    const settled = ({ active, pending }: State) => {
      const stop = pending && stopFor(pending.request, settings);
      return !pending || stop === "hold" || (active !== undefined && stop === undefined);
    };
    if (settled(this.state())) return undefined;
    return this.change((state) => {
      if (settled(state)) return undefined;
      if (!state.active) return this.promote(state, settings, now);
      delete state.pending;
      return undefined;
    });
  }
  /** Starts the waiting request, drops it when nobody wants it any more, or leaves it waiting when that cannot be told. */
  private promote(state: State, settings: TriggerSettings, now: number): Run | undefined {
    const waiting = state.pending?.request;
    if (!waiting) return undefined;
    const parked = automatic(waiting) && state.park.parkedAt !== undefined;
    if (!parked && stopFor(waiting, settings) === "hold") return undefined;
    delete state.pending;
    return parked || !this.wanted(waiting, settings) ? undefined : this.start(state, waiting, now);
  }
  private wanted(request: Request, settings: TriggerSettings): boolean {
    if (request.trigger === "manual" || request.trigger === "dream") return stopFor(request, settings) === undefined;
    return request.parts.some((part) => {
      const journal = new Journal(this.repo.runtime, part.conversation);
      if (request.trigger === "compaction") return settings.onCompaction && journal.mark().pendingCompaction;
      const { steps, bytes } = journal.backlog();
      return (settings.stepCount > 0 && steps >= settings.stepCount) || bytes >= maxPayload;
    });
  }
}
