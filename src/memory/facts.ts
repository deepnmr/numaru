// Fact extraction: what was said lands in a queue that survives a crash, a job with a single tool picks the facts,
// and this process writes them as one commit. Nothing is taken off the queue before that commit exists.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelRef } from "../contract.ts";
import { withLockSync } from "../core/lock.ts";
import { processAlive } from "../core/process.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { agreementDefaults, agreementsPath, applyRecords, NotThePerson, parseRecord, personsTurn, readLedger, renderLedger, type Agreement, type AgreementRecord, type AgreementSettings } from "./agreements.ts";
import { queueRefusals } from "./agreement-notices.ts";
import { failureCause, maskSecrets, MemoryError, parseFile, renderFile, secretLike } from "./files.ts";
import { Journal, maxPayload, spoken, type Row } from "./journal.ts";
import { agreementsFile, endedFile, type JobResult, type RunFacts } from "./jobs.ts";
import { addExplicit, findPerson, newPerson, people, renderNewCard, type PeopleLimits, type Person } from "./people.ts";
import { DirtyMemory, GitLocked, type Changes, type Repo } from "./repo.ts";

export const factsDeadlineMs = 15 * 60_000;
const starvedMs = 24 * 3_600_000;
const waits = [60_000, 300_000, 1_800_000, 7_200_000];
const batchTrailer = "Numaru-Facts-Batch";

export interface Range {
  conversation: string;
  from: number;
  to: number;
  at: string;
}
export type FailureReason = "child_exit" | "deadline" | "invalid_extraction" | "lock" | "dirty" | "interrupted" | "too_large" | "people_too_large" | "secret" | "other";
export interface Failure {
  conversation: string;
  to: number;
  state: "backoff" | "parked";
  streak: number;
  reason: FailureReason;
  detail: string;
  firstAt: string;
  lastAt: string;
  nextAt: string | undefined;
  /** The run that failed; the same one is never counted twice. */
  run: string;
}
export type Fact = { scope: "project"; text: string; date: string } | { scope: "person"; person: { name: string; aliases: string[] }; text: string; date: string };

/** Checks one record; throws with the reason, which the model gets to read. */
export function parseFact(value: unknown): Fact {
  const text = isRecord(value) && typeof value.text === "string" ? value.text.replace(/\s+/g, " ").trim() : "";
  if (!isRecord(value) || !text) throw new Error("text is missing.");
  const { date, scope, person } = value;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    throw new Error("date must be a real day as YYYY-MM-DD.");
  if (secretLike(text)) throw new Error("This looks like a secret and is not kept.");
  if (scope === "project") {
    if (person !== undefined) throw new Error('scope "project" takes no person.');
    return { scope, text, date };
  }
  if (scope !== "person") throw new Error('scope must be "person" or "project".');
  if (!isRecord(person) || typeof person.name !== "string" || !person.name.trim()) throw new Error("person needs a name.");
  const aliases = person.aliases ?? [];
  if (!Array.isArray(aliases) || !aliases.every((alias) => typeof alias === "string" && alias.trim())) throw new Error("aliases must be a list of names.");
  return { scope, person: { name: person.name.trim(), aliases: aliases as string[] }, text, date };
}

const key = (item: { conversation: string; to: number }) => `${item.conversation}\0${item.to}`;

export class FactsQueue {
  dir: string;
  repo: Repo;
  constructor(repo: Repo) {
    this.repo = repo;
    this.dir = join(repo.runtime, "facts");
  }
  private locked<T>(change: () => T): T {
    ensurePrivateDir(this.dir);
    return withLockSync(join(this.dir, "lock"), change, { waitMs: 2000 });
  }
  /** `anchors` names, for a transcript that was removed, the last row that was queued; null when none was. */
  private state(): { queue: Range[]; queued: Record<string, number>; anchors?: Record<string, string | null> } {
    const saved = readJsonFile(join(this.dir, "queue.json"));
    if (!isRecord(saved) || !Array.isArray(saved.queue) || !isRecord(saved.queued)) return { queue: [], queued: {} };
    return saved as unknown as { queue: Range[]; queued: Record<string, number>; anchors?: Record<string, string | null> };
  }
  private save(state: ReturnType<FactsQueue["state"]>): void {
    writePrivateFile(join(this.dir, "queue.json"), `${JSON.stringify(state)}\n`);
  }
  pending(): Range[] {
    return this.state().queue;
  }
  /** Queues what was said since the last time. The mark only moves forward. */
  add(journal: Journal, now = new Date()): Range | undefined {
    return this.locked(() => {
      const rows = journal.rows();
      const state = this.state();
      const anchor = state.anchors?.[journal.conversation];
      if (anchor !== undefined) {
        if (rows.length === 0) return undefined;
        // The transcript came back from the session: what was queued before goes no second time.
        state.queued[journal.conversation] = anchor === null ? 0 : rows.findLastIndex((row) => row.line === anchor) + 1;
        delete state.anchors![journal.conversation];
      }
      const queued = state.queued[journal.conversation] ?? 0;
      const from = rows.findIndex((row, i) => i >= queued && spoken(row));
      if (from < 0) {
        if (anchor !== undefined) this.save(state);
        return undefined;
      }
      const range = { conversation: journal.conversation, from, to: rows.length, at: now.toISOString() };
      state.queue.push(range);
      state.queued[journal.conversation] = rows.length;
      this.save(state);
      return range;
    });
  }
  /**
   * Before a transcript goes: only when nothing of it waits or failed, and then the mark becomes the row it stood on.
   * Call it inside the lock of the journal, with the transcript still there.
   */
  letGo(journal: Journal, remove: () => void): boolean {
    return this.locked(() => {
      const state = this.state();
      const { conversation } = journal;
      const held = readJsonFile(join(this.dir, "running.json"));
      const running = isRecord(held) && Array.isArray(held.ranges) && held.ranges.some((range: unknown) => isRecord(range) && range.conversation === conversation);
      if (running || state.queue.some((range) => range.conversation === conversation) || this.failures().some((failure) => failure.conversation === conversation)) return false;
      if (state.anchors?.[conversation] === undefined) {
        const queued = state.queued[conversation] ?? 0;
        state.anchors = { ...state.anchors, [conversation]: queued > 0 ? (journal.rows()[queued - 1]?.line ?? null) : null };
        delete state.queued[conversation];
        this.save(state);
      }
      remove();
      return true;
    });
  }
  done(ranges: readonly Range[]): void {
    const gone = new Set(ranges.map(key));
    this.locked(() => {
      const state = this.state();
      state.queue = state.queue.filter((range) => !gone.has(key(range)));
      this.save(state);
      this.saveFailures(this.failures().filter((failure) => !gone.has(key(failure))));
    });
  }

  /** Throws when the file cannot be read: guessing "no failures" would start a hopeless batch again and again. */
  failures(): Failure[] {
    const saved = readJsonFile(join(this.dir, "failures.json"));
    if (saved === undefined) return [];
    const valid = (item: unknown): item is Failure =>
      isRecord(item) &&
      typeof item.conversation === "string" &&
      typeof item.to === "number" &&
      typeof item.streak === "number" &&
      (item.state === "parked" || (item.state === "backoff" && typeof item.nextAt === "string" && !Number.isNaN(Date.parse(item.nextAt))));
    if (!isRecord(saved) || !Array.isArray(saved.entries) || !saved.entries.every(valid)) throw new MemoryError(`${join(this.dir, "failures.json")} is damaged.`);
    return saved.entries as Failure[];
  }
  private saveFailures(entries: Failure[]): void {
    if (entries.length > 0 || existsSync(join(this.dir, "failures.json"))) writePrivateFile(join(this.dir, "failures.json"), `${JSON.stringify({ entries })}\n`);
  }
  failed(ranges: readonly Range[], run: string, reason: FailureReason, detail: string, now = Date.now()): void {
    this.locked(() => {
      const entries = this.failures();
      for (const range of ranges) {
        const before = entries.find((item) => key(item) === key(range));
        if (before?.run === run) continue;
        const streak = (before?.streak ?? 0) + 1;
        // Nothing takes a batch out of the parked state but the person.
        const parked = before?.state === "parked" || reason === "too_large" || reason === "secret" || streak > waits.length;
        const at = new Date(now).toISOString();
        const next: Failure = {
          conversation: range.conversation,
          to: range.to,
          state: parked ? "parked" : "backoff",
          streak,
          reason,
          detail: maskSecrets(detail).replace(/\p{Cc}+/gu, " ").trim().slice(0, 512),
          firstAt: before?.firstAt ?? at,
          lastAt: at,
          nextAt: parked ? undefined : new Date(now + waits[streak - 1]!).toISOString(),
          run,
        };
        if (before) Object.assign(before, next);
        else entries.push(next);
      }
      this.saveFailures(entries);
    });
  }
  /** Lets failed batches run again. Returns how many there were. */
  retry(conversation?: string): number {
    return this.locked(() => {
      const entries = this.failures();
      const kept = conversation === undefined ? [] : entries.filter((item) => item.conversation !== conversation);
      this.saveFailures(kept);
      return entries.length - kept.length;
    });
  }

  /** One job per memory at a time, across all sessions. */
  claim(run: string, ranges: readonly Range[], now = Date.now()): boolean {
    return this.locked(() => {
      const held = readJsonFile(join(this.dir, "running.json"));
      if (isRecord(held)) return false;
      writePrivateFile(join(this.dir, "running.json"), JSON.stringify({ run, pid: process.pid, until: now + factsDeadlineMs + 60_000, ranges }));
      return true;
    });
  }
  release(run: string): void {
    this.locked(() => {
      const held = readJsonFile(join(this.dir, "running.json"));
      if (isRecord(held) && held.run === run) rmSync(join(this.dir, "running.json"), { force: true });
    });
  }
  /** Settles a job whose session is gone: its commit exists, or the batch counts as failed once. */
  recover(now = Date.now()): void {
    const held = readJsonFile(join(this.dir, "running.json"));
    if (!isRecord(held) || !Array.isArray(held.ranges)) return;
    if (held.pid === process.pid || (processAlive(Number(held.pid)) && now < Number(held.until))) return;
    const run = String(held.run);
    const ranges = held.ranges as Range[];
    if (this.repo.exists() && committed(this.repo, run)) this.done(ranges);
    else this.failed(ranges, run, "interrupted", "The session that ran this job ended before it was finished.", now);
    rmSync(join(this.dir, "runs", run), { recursive: true, force: true });
    this.release(run);
  }
}
const committed = (repo: Repo, run: string) => repo.run(["log", "-1", "--format=%H", "--fixed-strings", `--grep=${batchTrailer}: ${run}`], { accept: "any" }).stdout.trim() !== "";

export interface Payload {
  version: 1;
  today: string;
  primaryHuman: { name: string; aliases: string[] };
  knownPeople: { name: string; aliases: string[] }[];
  /** The agreements a correction may count for; left out when they are turned off. */
  agreements?: Pick<Agreement, "id" | "scope" | "by" | "text" | "n">[];
  entries: { conversation: string; rows: Row[] }[];
}
const text = (payload: Payload) => `${JSON.stringify(payload, null, 1)}\n`;
const day = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/**
 * Picks what one job can take. A conversation is worked through in order: when one of its parts has to wait, the later
 * ones wait too. A part that stopped for good holds nobody up; every fact carries its own date, so it may follow later. Those that waited a day come first, then the newest. Parts are never cut.
 */
export function selectBatch(
  queue: readonly Range[],
  failures: readonly Failure[],
  rows: (range: Range) => Row[],
  envelope: Omit<Payload, "entries">,
  now = Date.now(),
): { payload: Payload; ranges: Range[]; tooLarge: Range[]; envelopeTooLarge: boolean } {
  const payload: Payload = { ...envelope, entries: [] };
  const result = { payload, ranges: [] as Range[], tooLarge: [] as Range[], envelopeTooLarge: Buffer.byteLength(text(payload)) > maxPayload };
  if (result.envelopeTooLarge) return result;
  const held = new Map(failures.map((failure) => [key(failure), failure]));
  const groups = new Map<string, Range[]>();
  for (const range of queue) groups.set(range.conversation, [...(groups.get(range.conversation) ?? []), range]);
  const waited = ([oldest]: Range[]) => now - Date.parse(oldest!.at);
  const ordered = [...groups.values()]
    .map((group) => group.sort((a, b) => a.to - b.to))
    .sort((a, b) => {
      const [first, second] = [waited(a), waited(b)];
      if (first >= starvedMs !== second >= starvedMs) return first >= starvedMs ? -1 : 1;
      return first >= starvedMs ? second - first : first - second;
    });
  for (const group of ordered)
    for (const range of group) {
      const failure = held.get(key(range));
      if (failure?.state === "parked") continue;
      if (failure && now < Date.parse(failure.nextAt ?? "")) break;
      const entry = { conversation: range.conversation, rows: rows(range) };
      if (Buffer.byteLength(text({ ...envelope, entries: [entry] })) > maxPayload) {
        result.tooLarge.push(range);
        continue;
      }
      if (Buffer.byteLength(text({ ...envelope, entries: [...payload.entries, entry] })) > maxPayload) break;
      payload.entries.push(entry);
      result.ranges.push(range);
    }
  return result;
}

/** The files a batch of facts ends up in: a monthly list, or the record of the person. */
export function planFacts(repo: Repo, facts: readonly Fact[], limits: PeopleLimits): Changes {
  const changes: Changes = new Map();
  const known = people(repo);
  const months = new Map<string, Fact[]>();
  const persons = new Map<Person, { date: string; text: string }[]>();
  for (const fact of facts) {
    if (fact.scope === "project" || !limits.enabled) {
      const path = `notes/facts/${fact.date.slice(0, 7)}.md`;
      months.set(path, [...(months.get(path) ?? []), fact]);
      continue;
    }
    let person = findPerson(known, [fact.person.name, ...fact.person.aliases]);
    if (!person) {
      person = newPerson(known, fact.person.name, fact.person.aliases);
      known.push(person);
      changes.set(person.path, renderNewCard(person));
    }
    persons.set(person, [...(persons.get(person) ?? []), fact]);
  }
  const open = (path: string, description: string) => {
    const now = repo.read(path);
    return now === undefined ? { header: { description, extra: {} }, body: "" } : parseFile(now);
  };
  for (const [path, list] of months) {
    const file = open(path, `Facts stated in ${path.slice(12, 19)}`);
    const seen = new Set(file.body.split("\n"));
    const lines = list.map((fact) => `- [${fact.date}] ${fact.text}`).filter((line) => !seen.has(line) && seen.add(line));
    if (lines.length) changes.set(path, renderFile({ ...file, body: `${[file.body.trimEnd(), ...lines].filter(Boolean).join("\n")}\n` }));
  }
  for (const [person, list] of persons) {
    const path = `people/${person.slug}/observations.md`;
    const file = open(path, `Observations - ${person.name}`);
    changes.set(path, renderFile({ ...file, body: addExplicit(file.body, list) }));
  }
  return changes;
}

export interface FactsRunner {
  repo: Repo;
  /** Creates the repository when there is none yet. */
  prepare(): void;
  /** Models to try, best first. Undefined when none of the person's choice is connected. */
  models(): ModelRef[] | undefined;
  people(): PeopleLimits;
  /** Left out: agreements are not counted. */
  agreements?: () => AgreementSettings;
  run: RunFacts;
  signal: AbortSignal;
  now?: () => Date;
}
export type FactsOutcome = "empty" | "busy" | "skipped" | "failed" | "none" | "committed";

/** Works through the queue until nothing more can start now. A failure ends the round; its waiting time decides when to go on. */
export async function extractFacts(runner: FactsRunner): Promise<FactsOutcome> {
  let first: FactsOutcome | undefined;
  for (;;) {
    const outcome = await once(runner);
    first ??= outcome;
    if ((outcome !== "committed" && outcome !== "none") || runner.signal.aborted) return first;
  }
}

async function once({ repo, prepare, models, people: limits, agreements: agreeing, run: start, signal, now = () => new Date() }: FactsRunner): Promise<FactsOutcome> {
  const queue = new FactsQueue(repo);
  queue.recover();
  const waiting = queue.pending();
  if (waiting.length === 0 || signal.aborted) return "empty";
  const failures = queue.failures();
  const chain = models();
  if (!chain) return "skipped";
  prepare();
  const known = people(repo);
  const human = known.find((person) => person.slug === "human");
  const today = now();
  const run = randomUUID();
  const policy = agreeing?.() ?? { ...agreementDefaults, enabled: false };
  const journals = new Map<string, Journal>();
  const picked = selectBatch(
    waiting,
    failures,
    (range) => {
      const journal = journals.get(range.conversation) ?? new Journal(repo.runtime, range.conversation);
      journals.set(range.conversation, journal);
      return journal.rows().slice(range.from, range.to);
    },
    {
      version: 1,
      today: day(today),
      primaryHuman: { name: human?.name ?? "human", aliases: human?.aliases ?? [] },
      knownPeople: known.filter((person) => person !== human).map(({ name, aliases }) => ({ name, aliases })),
      ...(policy.enabled ? { agreements: readLedger(repo.read(agreementsPath)).items.map(({ id, scope, by, text, n }) => ({ id, scope, by, text, n })) } : {}),
    },
    today.getTime(),
  );
  if (picked.envelopeTooLarge) {
    const newest = new Map(waiting.map((range) => [range.conversation, range]));
    queue.failed([...newest.values()], run, "people_too_large", "The list of known people alone is larger than one job may be.");
    return "failed";
  }
  if (picked.tooLarge.length > 0) queue.failed(picked.tooLarge, run, "too_large", `One part of the conversation is larger than ${maxPayload} bytes.`);
  if (picked.ranges.length === 0) return "empty";
  if (!queue.claim(run, picked.ranges)) return "busy";
  // From here on the claim is this run's: whatever fails, the end gives it back, or this session stays busy until it ends.
  const dir = join(queue.dir, "runs", run);
  const drop = () => {
    // The input is a copy of the conversation; it is not kept.
    try {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch (error) {
      // Windows keeps a folder a process still works in; this runs in an abort listener, where a throw ends the session.
      if (process.platform !== "win32") throw error;
    } finally {
      queue.release(run);
    }
  };
  try {
    // A session that ends has no time to wait. Its job counts as not started, not as failed.
    signal.addEventListener("abort", drop, { once: true });
    ensurePrivateDir(dir);
    const input = join(dir, "payload.json");
    const output = join(dir, "facts.jsonl");
    writePrivateFile(input, text(picked.payload));
    writeFileSync(output, "", { mode: 0o600 });
    let result: JobResult | undefined;
    for (const model of chain.length > 0 ? chain : [undefined]) {
      result = await start({ dir, input, output, model, deadlineMs: factsDeadlineMs, signal });
      // Another model gets the same input only when this one did not get to work at all.
      if (result.code === 0 || result.timedOut || !result.blocked || readFileSync(output, "utf8") !== "" || existsSync(endedFile(output))) break;
    }
    if (signal.aborted) return "skipped";
    if (!result || (result.code !== 0 && !existsSync(endedFile(output)))) {
      queue.failed(picked.ranges, run, result?.timedOut ? "deadline" : "child_exit", failureCause(result?.stderr ?? "") || "The job ended without a result.");
      return "failed";
    }
    let facts: Fact[];
    let records: AgreementRecord[];
    try {
      const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
      // The tools refuse such a record already; one that is here all the same costs itself, not the batch.
      const proven = <T>(file: string, read: (value: unknown) => T): T[] =>
        lines(file).flatMap((line) => {
          try {
            return [read(JSON.parse(line))];
          } catch (error) {
            if (error instanceof NotThePerson) return [];
            throw error;
          }
        });
      facts = proven(output, (value) => {
        const fact = parseFact(value);
        personsTurn((value as { source?: unknown }).source, picked.payload);
        return fact;
      });
      const known = new Map((picked.payload.agreements ?? []).map((item) => [item.id, item.text]));
      records = policy.enabled ? proven(agreementsFile(output), (value) => parseRecord(value, picked.payload, known)) : [];
    } catch (error) {
      queue.failed(picked.ranges, run, "invalid_extraction", String(error));
      return "failed";
    }
    const subject = [facts.length > 0 ? `keep ${facts.length} ${facts.length === 1 ? "fact" : "facts"}` : "", records.length > 0 ? `count ${records.length} ${records.length === 1 ? "agreement" : "agreements"}` : ""].filter(Boolean).join(", ");
    const written =
      facts.length + records.length === 0
        ? undefined
        : repo.write(
            () => {
              const changes = planFacts(repo, facts, limits());
              if (records.length > 0) {
                const before = repo.read(agreementsPath);
                const ledger = readLedger(before);
                const applied = applyRecords(ledger.items, records, policy, ledger.receipts);
                changes.set(agreementsPath, renderLedger(before, applied.items, applied.receipts));
                // Before the commit: after it, a failure here would lose the rule or run the whole batch again.
                queueRefusals(repo, applied.refused, policy.maxItems);
              }
              return changes;
            },
            `chore(facts): ${subject}`,
            { "Numaru-Writer": "facts", [batchTrailer]: run },
          );
    queue.done(picked.ranges);
    return written ? "committed" : "none";
  } catch (error) {
    const reason = error instanceof DirtyMemory ? "dirty" : error instanceof MemoryError && /secret/.test(error.message) ? "secret" : error instanceof GitLocked || (error instanceof Error && error.constructor.name === "LockTimeout") ? "lock" : "other";
    queue.failed(picked.ranges, run, reason, error instanceof Error ? error.message : String(error));
    return "failed";
  } finally {
    signal.removeEventListener("abort", drop);
    if (!signal.aborted) drop();
  }
}

/** What a failure means for the person: trying again helps, or something has to change first. */
const causes: Record<FailureReason, { label?: string; fix?: string }> = {
  deadline: { label: "the job ran out of time" },
  lock: { label: "the memory was busy with another write" },
  interrupted: { label: "the session ended before the job was done" },
  other: {},
  child_exit: { fix: "the line above names the cause; when no model answers, set memory.facts.model or connect one with /login" },
  invalid_extraction: { label: "the answer of the model could not be read", fix: "another model in memory.facts.model" },
  too_large: { label: "one part of a conversation is too large for one job", fix: "nothing: that part stays too large, and a retry runs it the same way" },
  people_too_large: { label: "the list of known people is too large for one job", fix: "shorten people/, or turn memory.people.enabled off" },
  secret: { label: "something that looks like a secret", fix: "nothing: text like a secret is never kept" },
  dirty: { label: "the memory repository has uncommitted changes", fix: "/memfs diff, then commit or undo the changes" },
};

export function factsReport(repo: Repo, now = Date.now()): string {
  const queue = new FactsQueue(repo);
  const lines = [`Facts of ${repo.id}`, `waiting: ${queue.pending().length}`];
  let failures: Failure[];
  try {
    failures = queue.failures();
  } catch (error) {
    return [...lines, `Extraction is stopped: ${error instanceof Error ? error.message : String(error)} Repair or delete the file.`].join("\n");
  }
  if (failures.length === 0) return [...lines, "no failed batches"].join("\n");
  const parked = failures.filter((failure) => failure.state === "parked");
  const next = Math.min(...failures.flatMap((failure) => (failure.nextAt ? [Date.parse(failure.nextAt)] : [])));
  lines.push(`stopped: ${parked.length}`, `will be tried again: ${failures.length - parked.length}${Number.isFinite(next) ? ` (next in ${Math.max(0, Math.ceil((next - now) / 60_000))} min)` : ""}`);
  for (const failure of [...failures].sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 5))
    lines.push(`- ${failure.conversation}: ${failure.state} after ${failure.streak} (${failure.reason}) ${failure.detail.slice(0, 200)}${causes[failure.reason]?.label ? ` - ${causes[failure.reason]!.label}` : ""}`);
  if (failures.length > 5) lines.push(`... and ${failures.length - 5} more`);
  // The cause behind most stopped batches that only the person can remove.
  const counts = new Map<FailureReason, number>();
  for (const failure of parked) if (causes[failure.reason]?.fix) counts.set(failure.reason, (counts.get(failure.reason) ?? 0) + 1);
  const [first] = [...counts].sort((a, b) => b[1] - a[1]);
  return [...lines, first ? `What helps: ${causes[first[0]].fix}. Then: /facts retry [--conversation <id>]` : "Try them again: /facts retry [--conversation <id>]"].join("\n");
}
