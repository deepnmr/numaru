// Everything a session can do with another one. The tools, `nmr thread` and the layers above numaru all go through here and
// differ only in who is calling.
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve as resolvePath } from "node:path";
import type { ModelRef } from "../contract.ts";
import { gone } from "../core/process.ts";
import { byStart, closest, inScope, isIdStart, projectOf, resolve, workspaceFolders, type Place, type Scope } from "./address.ts";
import { number, text, type Row, type Store } from "./db.ts";
import { Refused, request, Unreached, type Address, type Info } from "./endpoint.ts";
import { answer, fail, Refusal, type Failure, type Outcome } from "./errors.ts";
import { follow, type FollowInput, type Shown } from "./follow.ts";
import { hostStarter, readLaunch, startHosted, type HostedRequest } from "./hosting.ts";
import { maskQuestions } from "./follow-state.ts";
import * as limits from "./limits.ts";
import { enqueue, fateOf, findMessage, once, retract, settleSend, undelivered, type Fate, type Mode, type NotWoken, type Origin, type SendRequest, type Sent } from "./messages.ts";
import { notifyOpeners } from "./notice.ts";
import { createRelay, decision, notAllowed, type HandOver } from "./relay.ts";
import { makeWorktree, removeWorktree, type ThreadWorktree, type WorktreeRequest } from "./worktree.ts";
import { findSaved, findSavedByStart, readFacts, readTranscript, savedAt, type Part, type ReadOptions, type Saved } from "./sessions.ts";

export const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export interface Caller {
  /** session:<id> or cli:<uid>. */
  principal: string;
  /** Id of the calling session, when it is one. */
  session?: string | undefined;
  /** Name shown to the receiver. */
  actor: string;
  cwd: string;
  turn?: string | undefined;
  cause?: string | undefined;
}
export interface Entry extends Place {
  created_at: string | null;
  file: string | null;
  address?: Address;
  info?: Info;
  note?: string;
}
export interface ThreadRow {
  thread_id: string;
  name: string | null;
  /** The name only stands in for a missing one: how the session began, or its folder. It is no address. */
  unnamed?: true;
  status: "live" | "resumable";
  cwd: string;
  created_at: string | null;
  updated_at: string | null;
  surface?: Info["surface"];
  state?: Info["phase"] | "archived";
  turn_id?: string;
  model?: string | null;
  thinking?: string;
  user_is_writing?: true;
  waiting?: Info["waiting"];
  /** The session that opened it with thread_create. */
  created_by?: { thread: string };
  archived?: true;
  worktree?: ThreadWorktree;
  error_note?: string;
}
const row = (entry: Entry): ThreadRow => ({
  thread_id: entry.thread_id,
  name: entry.name ?? (entry.title || basename(entry.cwd) || null),
  ...(entry.name === null ? { unnamed: true } : {}),
  status: entry.status,
  cwd: entry.cwd,
  created_at: entry.created_at,
  updated_at: entry.updated_at,
  ...(entry.info ? { surface: entry.info.surface, state: entry.info.archived ? "archived" : entry.info.phase, turn_id: entry.info.turn_id, model: entry.info.model, thinking: entry.info.thinking } : {}),
  ...(entry.info?.created_by ? { created_by: { thread: entry.info.created_by } } : {}),
  ...(entry.info?.archived ? { archived: true } : {}),
  ...(entry.info?.user_is_writing ? { user_is_writing: true } : {}),
  ...(entry.info?.waiting.length ? { waiting: maskQuestions(entry.info.waiting) } : {}),
  ...(entry.note ? { error_note: entry.note } : {}),
});

export interface Target {
  thread: string;
  all_scope?: boolean | undefined;
}
export interface SendInput extends Target {
  message: string;
  delivery?: Mode | undefined;
  expected_turn_id?: string | undefined;
  idempotency_key?: string | undefined;
  collapse_key?: string | undefined;
}

export const states = ["idle", "mid_turn", "waiting_question", "compacting", "not_answering", "archived"] as const;
export interface ListInput {
  all_scope?: boolean | undefined;
  /** Only the sessions this one opened, in every workspace. */
  children_of?: string | undefined;
  /** Part of the id, the name or the folder. */
  query?: string | undefined;
  state?: readonly string[] | undefined;
  limit?: number | undefined;
}
export interface ReadInput extends Target, ReadOptions {
  /** Waits this long for the session to finish what it is doing. */
  wait_ms?: number | undefined;
  /** Asks only what became of this message of the caller. */
  delivery_id?: string | undefined;
}
export interface Waited {
  /** settled: it has nothing more to do, or asks its user something. ended: it was closed. */
  outcome: "settled" | "timeout" | "cancelled" | "ended" | "not_waited";
  /** A state of the session, or why an idle one does not count as done: user_is_writing, message_waiting. */
  status: string;
  waited_ms: number;
  /** The turn that ended. Absent when none was seen. */
  turn_id?: string;
}
export interface CreateInput {
  name?: string | undefined;
  cwd?: string | undefined;
  fork_from?: string | undefined;
  skills?: readonly string[] | undefined;
  model?: string | undefined;
  reasoning?: string | undefined;
  /** Its first request. */
  prompt?: string | undefined;
  /** It works in a new git worktree of the repository at cwd. */
  worktree?: WorktreeRequest | undefined;
  idempotency_key?: string | undefined;
}
/** What the calling session brings along for a new one. */
export interface CreateFrom {
  agentDir: string;
  /** Where numaru keeps its worktrees. */
  configRoot: string;
  model: ModelRef | undefined;
  models: () => readonly ModelRef[];
}
/** Whether no folder is there. One that cannot be looked at may be. */
function folderMissing(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() !== true;
  } catch {
    return false;
  }
}
const full = ({ provider, id }: ModelRef) => `${provider}/${id}`;
/** A text that names a file, not a session: a saved conversation, or a path that begins like one. */
const pathLike = (address: string) => /\.jsonl$/i.test(address) || /^(\.{1,2}|~)[\\/]/.test(address) || /^[A-Za-z]:[\\/]/.test(address) || address.includes("\\");
/** `provider/id:level` names a model and the level it thinks at. */
function levelOf(pattern: string): { base: string; level: string } | undefined {
  const at = pattern.lastIndexOf(":");
  const level = pattern.slice(at + 1).toLowerCase();
  return at > 0 && (levels as readonly string[]).includes(level) ? { base: pattern.slice(0, at), level } : undefined;
}
export interface Stopped {
  id: string;
  title: string;
  kind: "job" | "helper";
}
export interface CloseInput {
  thread?: string | undefined;
  all_scope?: boolean | undefined;
  force?: boolean | undefined;
  graceful?: boolean | undefined;
  wait_ms?: number | undefined;
  idempotency_key?: string | undefined;
}

export function createGateway({ agentDir, store, caller, wakes }: { agentDir: string; store: Store; caller: () => Caller; wakes: () => boolean }) {
  async function entryOf(record: Row): Promise<Entry> {
    const file = text(record.file);
    const facts = file === null ? undefined : readFacts(file);
    const address = { socket: String(record.socket), secret: String(record.secret) };
    const base: Entry = {
      thread_id: String(record.id),
      name: facts?.name ?? text(record.name),
      title: facts?.opening ?? null,
      cwd: text(record.cwd) ?? "",
      created_at: facts?.created_at ?? (record.opened_at === null ? null : new Date(Number(record.opened_at)).toISOString()),
      updated_at: facts?.updated_at ?? null,
      file,
      status: "resumable",
    };
    try {
      const info = await request<Info>(address, "info");
      if (info.thread_id !== base.thread_id) throw new Error("Another session answers there.");
      return { ...base, name: info.name ?? base.name, cwd: info.cwd, file: info.file, status: "live", address, info };
    } catch (error) {
      const pid = number(record.pid);
      const dead = pid !== null && (await gone({ pid, started: text(record.started) }));
      // A crash leaves its row behind. It is shown for a day, as long as messages wait, and then forgotten.
      if (dead && Number(record.opened_at) < store.now() - limits.messageLifeMs)
        await store.write((tx) => tx.run("UPDATE sessions SET socket = NULL, secret = NULL WHERE id = ? AND holder IS ?", base.thread_id, record.holder!));
      return { ...base, note: dead ? "The process of this session ended without closing it." : `Not answering: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  const open = async (): Promise<Entry[]> => Promise.all((await store.read((tx) => tx.all("SELECT * FROM sessions WHERE socket IS NOT NULL"))).map(entryOf));
  async function openById(id: string): Promise<Entry | undefined> {
    const record = await store.read((tx) => tx.one("SELECT * FROM sessions WHERE id = ? AND socket IS NOT NULL", id));
    return record && entryOf(record);
  }
  const scopeOf = (all?: boolean): Scope => ({ cwd: caller().cwd, all: all === true });

  /** A session by address, running or only saved. An id is looked up directly; asking every session is for names. */
  async function find({ thread, all_scope }: Target): Promise<Entry> {
    const { session } = caller();
    if (thread === "self" && session === undefined) throw new Refusal("caller_context_missing", "Only a session can call itself self.");
    const address = thread === "self" ? session! : thread;
    const scope = scopeOf(all_scope || address === session);
    if (pathLike(address)) return byPath(address, scope);
    const direct = await openById(address);
    const running = direct ? [direct] : await open();
    let found = resolve(running, address, scope);
    if (found.kind === "error" && !direct) {
      // A saved session with this very id wins over another one that merely carries it as a name.
      const known = new Set(running.map((entry) => entry.thread_id));
      const entries = (saved: Saved[]) => saved.filter(({ id }) => !known.has(id)).map((facts): Entry => ({ ...facts, thread_id: facts.id, title: facts.opening, status: "resumable" }));
      const saved = entries(findSaved(agentDir, address, scope.all ? undefined : workspaceFolders(scope.cwd), found.error.code !== "not_found"));
      if (saved.length > 0) found = resolve(saved, address, scope);
      else if (found.error.code === "not_found" && isIdStart(address)) found = byStart([...running, ...entries(findSavedByStart(agentDir, address))], address, scope);
    }
    if (found.kind === "error") throw new Failed(found);
    return found.place;
  }
  /** A session by the path of its saved file. */
  async function byPath(address: string, scope: Scope): Promise<Entry> {
    const path = resolvePath(caller().cwd, address.startsWith("~") ? join(homedir(), address.slice(2)) : address);
    const facts = savedAt(path);
    if (!facts) throw new Refusal("not_found", `${path} is no saved session.`, { path }, "Give the path of a session file, or the thread_id from thread_list.");
    const entry: Entry = (await openById(facts.id)) ?? { ...facts, thread_id: facts.id, title: facts.opening, status: "resumable" };
    if (inScope([entry], scope).length === 0) throw new Refusal("scope_denied", `That session belongs to another workspace (${entry.cwd}).`, { cwd: entry.cwd });
    return entry;
  }
  /** A session that is open and can be asked. */
  async function running(target: Target): Promise<Entry & { address: Address; info: Info }> {
    const entry = await find(target);
    if (!entry.address || !entry.info) throw new Refusal("not_resumable", `Session ${entry.thread_id} is not open${entry.note ? `: ${entry.note}` : "."}`);
    return entry as Entry & { address: Address; info: Info };
  }
  const ask = async <T>({ address, thread_id }: Entry & { address: Address }, type: string, data: Record<string, unknown> = {}, timeoutMs = limits.requestMs): Promise<T> => {
    try {
      return await request<T>(address, type, data, timeoutMs);
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Refusal("host_unavailable", `Session ${thread_id} did not answer: ${error instanceof Error ? error.message : String(error)}`, error instanceof Unreached ? { reason: error.reason } : undefined);
    }
  };

  /** Watches a session until it has nothing more to do. */
  async function settled(entry: Entry, ms: number, signal: AbortSignal | undefined): Promise<Waited> {
    const from = Date.now();
    let { address } = entry;
    let status = "closed";
    let turn: string | undefined;
    let resting: number | undefined;
    const ending = (outcome: Waited["outcome"]): Waited => ({ outcome, status, waited_ms: Date.now() - from, ...(turn === undefined ? {} : { turn_id: turn }) });
    while (address) {
      if (signal?.aborted) return ending("cancelled");
      const info = await request<Info>(address, "info").catch(() => undefined);
      const now = Date.now();
      if (info?.thread_id !== entry.thread_id) {
        const present = await openById(entry.thread_id);
        address = present?.address;
        status = address ? "not_answering" : "closed";
        resting = undefined;
      } else {
        status = info.phase;
        // What the caller sent is not taken while the user writes, or before the session gets to it.
        if (status === "idle" && info.user_is_writing) status = "user_is_writing";
        else if (status === "idle" && (await undelivered(store, entry.thread_id, caller().principal))) status = "message_waiting";
        if (status === "idle" || status === "waiting_question") {
          resting ??= now;
          if (now - resting >= (turn === undefined && status === "idle" ? limits.waitQuietMs : limits.waitLookMs)) return ending("settled");
        } else {
          resting = undefined;
          if (info.phase !== "idle") turn = info.turn_id;
        }
      }
      if (now - from >= ms) return ending("timeout");
      await new Promise((done) => setTimeout(done, Math.min(limits.waitLookMs, ms - (now - from))));
    }
    return ending("ended");
  }

  /**
   * Starts a closed session without a terminal again, so that it takes what waits for it. One that had a terminal, or is
   * still running, is left alone. However many messages come, it is started once until it has come up or a minute passed.
   * Undefined when there was nothing to start, else whether that worked.
   */
  async function wakeUp(id: string): Promise<{ woken: true } | { not_woken: NotWoken } | undefined> {
    if (!wakes()) return undefined;
    const row = await store.read((tx) => tx.one("SELECT surface, cwd, file, launch, socket, pid, started FROM sessions WHERE id = ?", id));
    const launch = readLaunch(text(row?.launch));
    const cwd = text(row?.cwd);
    const file = text(row?.file);
    if (row?.surface !== "hosted" || !launch || !cwd || !file || !existsSync(file)) return undefined;
    const pid = number(row.pid);
    if (row.socket !== null && pid !== null && !(await gone({ pid, started: text(row.started) }))) return undefined;
    const missing = { not_woken: { reason: "folder_missing" as const, path: cwd } };
    if (folderMissing(cwd)) return missing;
    const now = store.now();
    const claimed = await store.write(
      (tx) =>
        tx.run(
          "UPDATE sessions SET woken_at = ? WHERE id = ? AND socket IS ? AND (woken_at IS NULL OR woken_at <= ? OR opened_at > woken_at)",
          ...[now, id, row.socket ?? null, now - limits.hostStartMs],
        ) === 1,
    );
    if (!claimed) return undefined;
    try {
      await hostStarter.wake({ agentDir, id, cwd, launch });
      return { woken: true };
    } catch (error) {
      // Nothing was started, so the next message need not wait out the minute.
      await store.write((tx) => tx.run("UPDATE sessions SET woken_at = NULL WHERE id = ? AND woken_at = ?", id, now));
      if (folderMissing(cwd)) return missing;
      return { not_woken: { reason: "start_failed", path: cwd, message: error instanceof Error ? error.message : String(error) } };
    }
  }
  async function deliver(send: SendRequest, entry: Pick<Entry, "address" | "thread_id">): Promise<Sent> {
    if (send.mode === "steer" && !entry.address) return fail("turn_conflict", "The session is not open, so it has no turn to steer.");
    const written = await enqueue(store, send);
    if ("settled" in written) return written.settled;
    let reached = entry.address !== undefined;
    if (entry.address)
      try {
        await request(entry.address, "wake", { deliveries: [written.fresh] }, limits.requestMs);
      } catch {
        // The message is safe in the store; the session finds it by itself or at its next start.
        reached = false;
      }
    const start = reached ? undefined : await wakeUp(entry.thread_id).catch(() => undefined);
    const sent = await settleSend(store, send, written.fresh, !reached);
    return start && sent.kind === "ok" ? { ...sent, ...start } : sent;
  }
  const relay = createRelay(store, {
    async hand(session, answer): Promise<HandOver> {
      const entry = await openById(session);
      if (!entry?.address) throw new Error(entry?.note ?? "It is not open.");
      return request<HandOver>(entry.address, "answer", answer, limits.requestMs);
    },
    send: async (send) => deliver(send, await find({ thread: send.target, all_scope: true })),
  });

  async function sendTo(entry: Entry, input: SendInput, opened = false): Promise<Sent> {
    const mode = input.delivery ?? "auto";
    if (input.message.trim() === "") return fail("invalid_arguments", "The message is empty.");
    if (Buffer.byteLength(input.message) > limits.backlogBytes) return fail("message_too_large", `A message may have at most ${limits.backlogBytes} bytes.`);
    if (mode === "steer" && !/^\d{1,15}$/.test(input.expected_turn_id ?? "")) return fail("invalid_arguments", "Steering needs expected_turn_id: the turn_id that thread_list shows for the session.");
    const { principal, session, actor, turn, cause, cwd } = caller();
    const project = projectOf(cwd);
    const origin: Origin = session === undefined ? { platform: "cli", account: actor, chat: "@cli", thread: "@chat", message: "-", project } : { session, ...(opened ? { opened } : {}), project };
    const sender = { principal, node: session ?? principal, actor, origin, turn, cause };
    const sent = await deliver(
      {
        sender,
        target: entry.thread_id,
        body: input.message,
        mode,
        expected_turn: mode === "steer" ? Number(input.expected_turn_id) : undefined,
        key: input.idempotency_key ?? `call:${crypto.randomUUID()}`,
        collapse_key: input.collapse_key,
      },
      entry,
    );
    if (session && !opened && sent.kind === "ok" && !sent.deduplicated && !sent.collapsed) {
      // A notice cannot undo a send. Use exact opener IDs and bypass sendTo to avoid recursion.
      await answer(() =>
        notifyOpeners(store, { sender, sent }, async (notice) => {
          const parent = await openById(notice.target);
          return deliver(notice, parent ?? { thread_id: notice.target });
        }),
      );
    }
    return sent;
  }
  const sessionId = async (address: string | undefined, all?: boolean): Promise<string> => {
    const { session } = caller();
    if (session !== undefined && (address === undefined || address === "self" || address === session)) return session;
    if (address === undefined) throw new Refusal("caller_context_missing", "Name the session.");
    return (await find({ thread: address, all_scope: all })).thread_id;
  };

  return {
    store,
    relay,
    sessionId,
    wakeUp,
    async list({ all_scope, children_of, query, state, limit }: ListInput = {}): Promise<Outcome<{ threads: ThreadRow[]; scope: "workspace" | "all"; rows_omitted?: number }>> {
      const unknown = state?.filter((word) => !(states as readonly string[]).includes(word)) ?? [];
      if (unknown.length > 0) return fail("invalid_arguments", `These are no states of a session: ${unknown.join(", ")}.`, { allowed: states });
      // What a session opened may work in a folder of its own, a worktree for one.
      const parent = children_of === undefined ? undefined : await sessionId(children_of, true);
      const all = all_scope === true || parent !== undefined;
      const entries = inScope(await open(), scopeOf(all));
      entries.sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "") || a.thread_id.localeCompare(b.thread_id));
      const wanted = query?.toLowerCase();
      const rows = entries.map(row).filter((found) => {
        if (parent !== undefined && found.created_by?.thread !== parent) return false;
        if (state ? !state.includes(found.state ?? "not_answering") : found.archived) return false;
        return wanted === undefined || [found.thread_id, found.name, found.cwd].some((field) => field?.toLowerCase().includes(wanted));
      });
      const threads = rows.slice(0, limit);
      return { kind: "ok", threads, scope: all ? "all" : "workspace", ...(threads.length < rows.length ? { rows_omitted: rows.length - threads.length } : {}) };
    },
    async read(input: ReadInput, signal?: AbortSignal): Promise<
      Outcome<Part & { thread_id: string; name: string | null; source: "live" | "saved"; state?: Info["phase"]; wait?: Waited; delivery?: Fate; error_note?: string }>
    > {
      const { delivery_id, wait_ms } = input;
      if (delivery_id !== undefined) {
        const other = (["cursor", "limit", "from_start", "wait_ms", "max_bytes"] as const).find((name) => input[name] !== undefined);
        if (other) return fail("invalid_arguments", `delivery_id asks only for the fate of a message and cannot be combined with ${other}. Nothing was read.`, undefined, "Ask for the message and read the session in two calls.");
      }
      let entry = await find(input);
      if (delivery_id !== undefined) {
        const known = await fateOf(store, delivery_id, caller().principal);
        const delivery: Fate = known?.target === entry.thread_id ? known.fate : { delivery_id, state: "outcome_unavailable" };
        return { kind: "ok", thread_id: entry.thread_id, name: entry.name ?? entry.title, items: [], truncated: false, source: entry.info ? "live" : "saved", delivery };
      }
      let wait: Waited | undefined;
      if (wait_ms === 0) wait = { outcome: "not_waited", status: entry.info?.phase ?? "closed", waited_ms: 0 };
      else if (wait_ms !== undefined) {
        if (entry.thread_id === caller().session) return fail("invalid_arguments", "A session cannot wait for its own turn to end.", undefined, "Read without wait_ms.");
        wait = await settled(entry, Math.min(wait_ms, limits.waitMostMs), signal);
        entry = (await openById(entry.thread_id)) ?? { file: entry.file, thread_id: entry.thread_id, name: entry.name, title: entry.title, cwd: entry.cwd, created_at: entry.created_at, updated_at: entry.updated_at, status: "resumable" };
      }
      const part = entry.file === null ? { kind: "ok" as const, items: [], truncated: false } : await readTranscript(entry.file, input);
      if (part.kind === "error") return part;
      return {
        ...part,
        thread_id: entry.thread_id,
        name: entry.name ?? entry.title,
        source: entry.info ? "live" : "saved",
        ...(entry.info ? { state: entry.info.phase } : {}),
        ...(wait ? { wait } : {}),
        ...(entry.note ? { error_note: entry.note } : {}),
      };
    },
    send: async (input: SendInput): Promise<Sent> => sendTo(await find(input), input),
    async handoff(input: SendInput & { match?: "exact" | "fuzzy" | undefined }): Promise<Outcome<{ thread: ThreadRow; resolved_by: "exact" | "fuzzy" } & Omit<Extract<Sent, { kind: "ok" }>, "kind">>> {
      let entry: Entry;
      if (input.match === "fuzzy") {
        const found = closest(inScope(await open(), scopeOf(input.all_scope)).filter((place) => place.thread_id !== caller().session), input.thread);
        if (found.kind === "error") return found;
        entry = found.place;
      } else entry = await find(input);
      const sent = await sendTo(entry, input);
      return sent.kind === "ok" ? { ...sent, thread: row(entry), resolved_by: input.match ?? "exact" } : sent;
    },
    interrupt: (input: Target & { turn_id?: string | undefined; idempotency_key?: string | undefined }) =>
      once<{ thread_id: string; interrupted: boolean; turn_id?: string; background: Stopped[] }>(store, caller().principal, "interrupt", input.idempotency_key, input, async () => {
        const entry = await running(input);
        if (input.turn_id !== undefined && entry.info.phase !== "idle" && entry.info.turn_id !== input.turn_id) return fail("turn_conflict", "The session is already in another turn.", { turn_id: entry.info.turn_id });
        const { interrupted, background = [] } = await ask<{ interrupted: boolean; background?: Stopped[] }>(entry, "interrupt");
        return { kind: "ok", thread_id: entry.thread_id, interrupted, ...(interrupted ? { turn_id: entry.info.turn_id } : {}), background };
      }),
    close: (input: CloseInput) =>
      once<{ thread_id: string; closed: boolean; reason: string; dropped_deliveries: string[]; background?: Stopped[] }>(store, caller().principal, "close", input.idempotency_key, input, async () => {
        if (input.wait_ms !== undefined && input.graceful !== true) return fail("invalid_arguments", "wait_ms requires graceful: true.");
        if (input.force && input.graceful) return fail("invalid_arguments", "A close is either forced or graceful, not both.");
        const entry = await find({ ...input, thread: input.thread ?? "self" });
        const id = entry.thread_id;
        if (!entry.address || !entry.info) return { kind: "ok", thread_id: id, closed: false, reason: "already_closed", dropped_deliveries: [] };
        if (entry.info.surface !== "hosted")
          return fail("unsupported", `Session ${id} runs in a terminal or in another program, which closes it.`, { surface: entry.info.surface }, "Ask the user to close it where it runs.");
        const wait = Math.min(input.wait_ms ?? limits.closeWaitMs, limits.closeMostMs);
        const self = id === caller().session;
        const answered = await ask<{ closed: boolean; reason: string; pending?: string[]; dropped?: string[]; background?: Stopped[] }>(
          { ...entry, address: entry.address },
          "close",
          { force: input.force === true, graceful: input.graceful === true, wait_ms: wait, self },
          input.graceful && !self ? wait + limits.requestMs : limits.requestMs,
        );
        const dropped_deliveries = answered.dropped ?? [];
        if (answered.reason === "unread") {
          const pending = answered.pending ?? [];
          return fail("turn_active", `Session ${id} has ${pending.length} message(s) it has not read yet (${pending.join(", ")}); closing it now would drop them.`, { pending_deliveries: pending, retry_with: { force: true } });
        }
        if (answered.reason === "still_running")
          return fail(
            "turn_active",
            `Session ${id} did not finish its turn within ${wait} ms. It stays open and takes messages again.`,
            { reason: "still_running", dropped_deliveries },
            "Close it again later, with a longer wait_ms, or with force: true to stop the turn.",
          );
        if (!answered.closed) return fail("unsupported", `Session ${id} cannot be closed from outside.`);
        return { kind: "ok", thread_id: id, closed: true, reason: answered.reason, dropped_deliveries, ...(answered.background ? { background: answered.background } : {}) };
      }),
    /** Sets a session aside: the list leaves it out unless asked for archived ones. */
    async archive(input: Target & { archived?: boolean | undefined }): Promise<Outcome<{ thread_id: string; archived: boolean }>> {
      const entry = await running(input);
      const archived = input.archived !== false;
      await ask(entry, "archive", { archived });
      return { kind: "ok", thread_id: entry.thread_id, archived };
    },
    /** Withdraws a message of the caller that the session has not taken yet. */
    async retract(input: Target & { delivery_id: string }): Promise<Outcome<{ thread_id: string; delivery_id: string; retracted: boolean; reason: "retracted" | "too_late"; status: string }>> {
      const entry = await find(input);
      const { delivery_id } = input;
      const message = await store.read((tx) => findMessage(tx, delivery_id));
      if (message?.target !== entry.thread_id)
        return fail("not_found", `Session ${entry.thread_id} holds no message ${delivery_id}.`, { delivery_id }, "Use the delivery_id that thread_send answered for this session.");
      if (message.sender !== caller().principal)
        return fail("scope_denied", "Only its sender can withdraw a message.", { delivery_id, reason: "not_sender" }, "Ask the one that sent it, or interrupt the turn once it starts.");
      const done = { kind: "ok" as const, thread_id: entry.thread_id, delivery_id };
      if (await retract(store, delivery_id)) return { ...done, retracted: true, reason: "retracted", status: "canceled" };
      const now = (await store.read((tx) => findMessage(tx, delivery_id)))!;
      if (now.state === "refused") return { ...done, retracted: now.reason === "retracted", reason: now.reason === "retracted" ? "retracted" : "too_late", status: "canceled" };
      if (now.outcome === "steered")
        return fail("invalid_arguments", "The message went into a running turn; there is no turn of its own to withdraw.", { delivery_id, reason: "steer_not_retractable" }, "Interrupt that turn with thread_interrupt instead.");
      return { ...done, retracted: false, reason: "too_late", status: now.state === "applied" ? "completed" : "running" };
    },
    rename: (input: { thread?: string | undefined; all_scope?: boolean | undefined; name: string; idempotency_key?: string | undefined }) =>
      once<{ thread_id: string; name: string }>(store, caller().principal, "rename", input.idempotency_key, input, async () => {
        const name = input.name.trim().replace(/\s+/g, " ");
        const entry = await running({ ...input, thread: input.thread ?? "self" });
        const others = (await open()).filter((place) => place.thread_id !== entry.thread_id);
        const taken = resolve(others, name, { cwd: "", all: true });
        if (taken.kind === "error" && taken.error.code === "invalid_arguments") return fail("invalid_arguments", "The new name is empty or holds control characters.");
        if (taken.kind === "ok" || taken.error.code === "ambiguous_target") return fail("name_conflict", `Another session is already called "${name}".`);
        await ask(entry, "rename", { name });
        return { kind: "ok", thread_id: entry.thread_id, name };
      }),
    setModel: (input: Target & { model: string; provider?: string | undefined; reasoning?: string | undefined; idempotency_key?: string | undefined }) =>
      once<{ thread_id: string; model: { provider: string; id: string }; thinking?: string }>(store, caller().principal, "set_model", input.idempotency_key, input, async () => {
        let pattern = input.model.trim();
        if (pattern === "") return fail("invalid_arguments", "The model is empty.");
        const named = levelOf(pattern);
        if (input.reasoning !== undefined && named !== undefined && named.level !== input.reasoning)
          return fail("invalid_arguments", `model ends in the level "${named.level}" and reasoning asks for "${input.reasoning}". Nothing was done.`, { field: "reasoning", conflicts_with: "model" }, "Name the level once.");
        if (input.reasoning !== undefined && named === undefined) pattern = `${pattern}:${input.reasoning}`;
        const entry = await running(input);
        const all = await ask<{ provider: string; id: string }[]>(entry, "models");
        const known = all.filter(({ provider }) => input.provider === undefined || provider.toLowerCase() === input.provider.trim().toLowerCase());
        const matching = (wanted: string) =>
          [
            known.filter((model) => full(model).toLowerCase() === wanted),
            known.filter((model) => model.id.toLowerCase() === wanted),
            known.filter((model) => model.id.toLowerCase().includes(wanted)),
          ].find((found) => found.length > 0);
        // A level behind a colon counts only when the whole text names no model.
        let hits = matching(pattern.toLowerCase());
        const level = hits ? undefined : levelOf(pattern);
        if (level) hits = matching(level.base.toLowerCase());
        if (!hits) {
          const available = all.slice(0, 20).map(full);
          const slash = pattern.indexOf("/");
          const provider = slash > 0 ? pattern.slice(0, slash) : input.provider?.trim();
          if (provider && !all.some((model) => model.provider.toLowerCase() === provider.toLowerCase()))
            return fail(
              "model_not_found",
              `Provider "${provider}" has no models in that session.`,
              { reason: "provider_not_configured", provider, available_providers: [...new Set(all.map((model) => model.provider))].sort(), available },
              "Choose one of the available providers, or sign in to that provider first.",
            );
          return fail("model_not_found", `The session has no model that matches "${input.model}".`, { available }, "Use one of the available models.");
        }
        if (hits.length > 1) return fail("model_ambiguous", `${hits.length} models match "${input.model}".`, { candidates: hits.slice(0, 10).map(full) }, "Give the model as provider/id.");
        const [model] = hits as [{ provider: string; id: string }];
        await ask(entry, "set_model", model);
        const done = { kind: "ok" as const, thread_id: entry.thread_id, model: { provider: model.provider, id: model.id } };
        if (!level) return done;
        const supported = await ask<string[]>(entry, "levels");
        if (!supported.includes(level.level))
          return fail("thinking_level_unsupported", `The session now uses ${full(model)}, which cannot think at level ${level.level}.`, { model: full(model), supported }, "Set one of the supported levels with thread_set_reasoning.");
        await ask(entry, "set_reasoning", { level: level.level, scope: "session" });
        return { ...done, thinking: level.level };
      }),
    setReasoning: (input: Target & { level: string; scope?: "session" | "turn" | undefined; idempotency_key?: string | undefined }) =>
      once<{ thread_id: string; level: string; scope: string }>(store, caller().principal, "set_reasoning", input.idempotency_key, input, async () => {
        const entry = await running(input);
        const supported = await ask<string[]>(entry, "levels");
        if (!supported.includes(input.level)) return fail("thinking_level_unsupported", `The model of this session cannot think at level ${input.level}.`, { supported }, "Choose a supported level.");
        const scope = input.scope ?? "session";
        await ask(entry, "set_reasoning", { level: input.level, scope });
        return { kind: "ok", thread_id: entry.thread_id, level: input.level, scope };
      }),
    create: (input: CreateInput, from: CreateFrom) =>
      once<{ thread: ThreadRow; requested_skills?: string[]; prompt?: Sent }>(store, caller().principal, "create", input.idempotency_key, input, async () => {
        if (process.platform === "win32") return fail("unsupported", "Sessions cannot reach each other on Windows yet.");
        const { name, prompt, reasoning } = input;
        if (prompt !== undefined && prompt.trim() === "") return fail("invalid_arguments", "The prompt is empty.");
        if (prompt !== undefined && Buffer.byteLength(prompt) > limits.toolMessageBytes) return fail("message_too_large", `The prompt has more than ${limits.toolMessageBytes} bytes.`);
        let { model } = from;
        if (input.model !== undefined) {
          const wanted = input.model.trim().toLowerCase();
          const known = from.models();
          model = known.find((item) => full(item).toLowerCase() === wanted);
          if (!model) return fail("model_not_found", `There is no model ${input.model}. No session was opened.`, { available: known.slice(0, 20).map(full) }, "Give one of the available models as provider/id.");
        }
        const skills = [...new Set(input.skills ?? [])];
        const wrong = skills.filter((skill) => !/^[a-z0-9][a-z0-9-]{0,63}$/.test(skill));
        if (wrong.length > 0) return fail("invalid_arguments", `These are not names of skills: ${wrong.join(", ")}.`, { invalid: wrong });
        if (name !== undefined) {
          const taken = resolve(await open(), name, { cwd: "", all: true });
          if (taken.kind === "ok" || taken.error.code === "ambiguous_target") return fail("name_conflict", `A session is already called "${name}".`, undefined, "Use that session by its thread_id, or choose another name.");
          if (taken.error.code === "invalid_arguments") return taken;
        }
        const fork = input.fork_from === undefined ? undefined : await find({ thread: input.fork_from, all_scope: true });
        if (fork && !fork.file) return fail("not_resumable", "That session has nothing saved yet to continue from.");
        let cwd = resolvePath(caller().cwd, input.cwd ?? ".");
        if (!existsSync(cwd)) return fail("invalid_arguments", `There is no folder ${cwd}.`, { reason: "folder_missing", path: cwd });
        const worktree = input.worktree ? await makeWorktree(cwd, join(from.configRoot, "worktrees", "threads"), input.worktree) : undefined;
        if (worktree) cwd = worktree.path;
        const order: HostedRequest = { agentDir: from.agentDir, model, level: reasoning, cwd, name: name?.trim(), fork: fork?.file ?? undefined, skills, openedBy: caller().session };
        let id: string;
        try {
          id = await startHosted(order, async (thread) => (await openById(thread))?.info !== undefined);
        } catch (error) {
          if (worktree) await removeWorktree(worktree);
          throw error;
        }
        const entry = await openById(id);
        if (!entry?.info) return fail("host_unavailable", "The new session closed right after its start.", worktree ? { worktree } : undefined);
        // The session exists by now, so a refused prompt is part of the answer and no failure of the call.
        const sent = prompt === undefined ? undefined : await answer(() => sendTo(entry, { thread: id, message: prompt }, true));
        return { kind: "ok", thread: { ...row(entry), ...(worktree ? { worktree } : {}) }, ...(skills.length > 0 ? { requested_skills: skills } : {}), ...(sent ? { prompt: sent } : {}) };
      }),
    /** Answers a question the session waits for. `person`: the user confirmed it, so a question about permission may be approved. */
    async answer(input: Target & { request_id: string; text: string; person?: boolean | undefined }): Promise<Outcome<{ thread_id: string; request_id: string }>> {
      const entry = await running(input);
      const { request_id, text: body } = input;
      const asked = entry.info.waiting.find((question) => question.request_id === request_id);
      if (asked?.permission && input.person !== true && decision(body) !== false)
        return fail("sender_not_allowed", notAllowed, { thread_id: entry.thread_id, request_id, title: asked.title, permission: true });
      const handed = await ask<HandOver>(entry, "answer", { request_id, text: body, via: input.person === true ? "person" : "program" });
      if (handed.taken) return { kind: "ok", thread_id: entry.thread_id, request_id };
      const details = { thread_id: entry.thread_id, request_id };
      if (handed.reason === "sender_not_allowed") return fail("sender_not_allowed", notAllowed, { ...details, permission: true });
      if (handed.reason === "already_resolved") return fail("already_answered", "The question has its answer.", details);
      if (handed.reason === "unreadable")
        return fail("invalid_arguments", asked?.kind === "confirm" ? "This question takes yes or no." : "This question takes one of its options.", { ...details, options: asked?.options });
      return fail("not_found", `Session ${entry.thread_id} waits for no question ${request_id}.`, details, "Look at waiting in thread_list for the questions that are open.");
    },
    /** Prints a session as it goes, until its turn ends or, when asked, until it closes. */
    follow: (input: FollowInput, show: (event: Shown) => void, signal?: AbortSignal) =>
      follow(
        {
          find,
          async holder(id) {
            const record = await store.read((tx) => tx.one("SELECT socket, secret FROM sessions WHERE id = ? AND socket IS NOT NULL", id));
            return record ? { socket: String(record.socket), secret: String(record.secret) } : undefined;
          },
        },
        input,
        show,
        signal,
      ),
    /** Tells a running session to look into the store. False when it cannot be reached. */
    async wake(id: string): Promise<boolean> {
      const entry = await openById(id);
      if (!entry?.address) return false;
      return request(entry.address, "wake", {}).then(
        () => true,
        () => false,
      );
    },
  };
}
export type Gateway = ReturnType<typeof createGateway>;

/** Carries a failure that was already put into words. */
class Failed extends Refusal {
  constructor({ error }: Failure) {
    super(error.code, error.message, error.details, error.next_action);
  }
}
