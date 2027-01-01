// Messages between sessions, from the sender's transaction to the receiver's record of having taken them.
//   queued -> admitting -> admitted -> applied      or refused
// Only the receiving session moves a message out of `queued`; the sender reads the outcome from the row.
import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { gone } from "../core/process.ts";
import { number, type Row, type Store, type Tx } from "./db.ts";
import { fail, LockWait, Refusal, type Code, type Outcome } from "./errors.ts";
import { readHolder, type Holder } from "./holder.ts";
import * as limits from "./limits.ts";

export type Mode = "auto" | "steer" | "follow_up";
export type State = "queued" | "admitting" | "admitted" | "applied" | "refused";
export type Reason = "not_steerable" | "turn_conflict" | "expired" | "binding_closed" | "superseded" | "target_closed" | "retracted";
/** The person behind a chat message, as the connecting program vouches for them. */
export interface Author {
  platform_user_id: string;
  display: string;
  user_id?: string;
}
export type Origin =
  /** `opened`: the session was made for this message by the one that sent it. `project`: what the sender works on. */
  | { session: string; opened?: true; project?: string; notice?: string }
  | { platform: string; account: string; chat: string; thread: string; message: string; author?: Author; project?: string };
export interface Message {
  id: string;
  target: string;
  seq: number;
  sender: string;
  actor: string;
  origin: Origin;
  chain: string;
  hop: number;
  body: string;
  mode: Mode;
  lane: "steer" | "follow_up" | null;
  expected_turn: number | null;
  state: State;
  reason: string | null;
  claimed_by: string | null;
  outcome: string | null;
  turn: number | null;
  binding: string | null;
  binding_revision: number | null;
}
export interface Sender {
  /** Whose receipts and budgets apply: session:<id>, cli:<uid> or binding:<id>. */
  principal: string;
  /** Key of the rate limit when it differs from the principal: every person in a chat has a budget of their own. */
  bucket?: string;
  /** The session that sends, or the principal of anybody else. */
  node: string;
  actor: string;
  origin: Origin;
  turn?: string | undefined;
  /** The message this one follows from. Known from what the session took in, never from what a model claims. */
  cause?: string | undefined;
  binding?: { id: string; revision: number };
}
export interface SendRequest {
  sender: Sender;
  target: string;
  body: string;
  mode: Mode;
  expected_turn?: number | undefined;
  key: string;
  /** A newer message under the same key takes the place of one that still waits. */
  collapse_key?: string | undefined;
}
export type Sent = Outcome<{
  thread_id: string;
  delivery_id: string;
  message_seq: number;
  delivery: { kind: "started" | "steered"; turn_id: string } | { kind: "queued" | "queued_offline"; queue_position: number };
  effective_mode: Mode;
  deduplicated: boolean;
  /** The session already holds the sender's earlier message under the same collapse_key; this text was not delivered. */
  collapsed?: true;
  /** The session was closed and has been started again for this message. */
  woken?: true;
  /** The session is closed and could not be started again for this message, which waits for its next start. */
  not_woken?: NotWoken;
}>;
/** `path` is the folder the session works in. */
export type NotWoken = { reason: "folder_missing"; path: string } | { reason: "start_failed"; path: string; message: string };

export const openStates = "('queued','admitting','admitted')";

const fromRow = (row: Row): Message => ({ ...(row as unknown as Message), origin: JSON.parse(String(row.origin)) as Origin });
export const findMessage = (tx: Tx, id: string): Message | undefined => {
  const row = tx.one("SELECT * FROM messages WHERE id = ?", id);
  return row && fromRow(row);
};
const position = (tx: Tx, message: Message): number =>
  Math.max(1, number(tx.one(`SELECT count(*) AS n FROM messages WHERE target = ? AND seq <= ? AND state IN ${openStates}`, message.target, message.seq)?.n) ?? 1);

/** Fingerprint of a call's arguments. The order of the keys and missing values do not matter. */
export function fingerprint(value: unknown): string {
  const plain = (part: unknown): unknown =>
    Array.isArray(part)
      ? part.map(plain)
      : typeof part === "object" && part !== null
        ? Object.fromEntries(Object.entries(part).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, plain(item)]))
        : part;
  return createHash("sha256").update(JSON.stringify(plain(value))).digest("hex");
}
export const sendArguments = (request: Pick<SendRequest, "target" | "body" | "mode" | "expected_turn" | "collapse_key">, binding: Sender["binding"], author: Author | undefined): string =>
  fingerprint({ target: request.target, body: request.body, mode: request.mode, turn: request.expected_turn, binding, author, collapse: request.collapse_key });

const refusals: Record<Reason, [Code, string, string?]> = {
  not_steerable: ["not_steerable", "The session has no running turn that could be steered."],
  turn_conflict: ["turn_conflict", "The session is no longer in the turn this message was meant for."],
  expired: ["not_resumable", "The session did not take the message within a day.", "Send it again if it still matters."],
  binding_closed: ["binding_inactive", "The binding was moved or closed before the session took the message."],
  superseded: ["not_resumable", "A newer message of the same sender with the same collapse_key took its place before the session read it.", "Nothing to do."],
  target_closed: ["not_resumable", "The session was closed before it read the message.", "Send it again if it still matters: a later message reaches the session at its next start."],
  retracted: ["not_resumable", "Its sender withdrew the message before the session read it.", "Nothing to do."],
};
export function sentResult(tx: Tx, message: Message, offline: boolean, deduplicated = false): Sent {
  if (message.state === "refused") {
    const [code, words, action] = refusals[message.reason as Reason];
    return fail(code, words, { delivery_id: message.id }, action);
  }
  const taken = (message.state === "admitted" || message.state === "applied") && (message.outcome === "started" || message.outcome === "steered");
  return {
    kind: "ok",
    thread_id: message.target,
    delivery_id: message.id,
    message_seq: message.seq,
    delivery: taken
      ? { kind: message.outcome as "started" | "steered", turn_id: String(message.turn) }
      : { kind: offline && message.state === "queued" ? "queued_offline" : "queued", queue_position: position(tx, message) },
    effective_mode: message.lane ?? message.mode,
    deduplicated,
  };
}

interface Receipt {
  args: string;
  state: "begun" | "done" | "unclear";
  instance: string;
  message: string | null;
  result: string | null;
  note: string | null;
}
const receiptOf = (tx: Tx, principal: string, operation: string, key: string, now: number): Receipt | undefined => {
  tx.run("DELETE FROM receipts WHERE principal = ? AND operation = ? AND key = ? AND expires_at <= ?", principal, operation, key, now);
  return tx.one("SELECT args, state, instance, message, result, note FROM receipts WHERE principal = ? AND operation = ? AND key = ?", principal, operation, key) as unknown as Receipt | undefined;
};
const settleReceipt = (tx: Tx, principal: string, operation: string, key: string, result: unknown) =>
  tx.run("UPDATE receipts SET state = 'done', result = ? WHERE principal = ? AND operation = ? AND key = ? AND state = 'begun'", JSON.stringify(result), principal, operation, key);

/** What a repeated send is told. Nothing here sends again. */
function repeated(store: Store, tx: Tx, receipt: Receipt, principal: string, key: string, args: string): Sent {
  if (receipt.args !== args) return fail("idempotency_conflict", "This key was used before for a different message.");
  if (receipt.state === "done" && receipt.result !== null) {
    const result = JSON.parse(receipt.result) as Sent;
    return result.kind === "ok" ? { ...result, deduplicated: true } : result;
  }
  const message = receipt.message === null ? undefined : findMessage(tx, receipt.message);
  if (receipt.state === "begun" && message && ["admitted", "applied", "refused"].includes(message.state)) {
    // The sender never heard back, but the row proves what became of the message.
    const result = sentResult(tx, message, false);
    settleReceipt(tx, principal, "send", key, result);
    return result.kind === "ok" ? { ...result, deduplicated: true } : result;
  }
  if (receipt.state === "begun" && receipt.instance === store.instance) return fail("idempotency_in_progress", "The same message is being sent right now.");
  tx.run("UPDATE receipts SET state = 'unclear' WHERE principal = ? AND operation = 'send' AND key = ?", principal, key);
  return fail("idempotency_uncertain", "An earlier call with this key ended before it knew whether the session took the message.", { delivery_id: receipt.message, state: message?.state ?? null });
}
/** The answer for a chat event that was delivered before, whatever its binding did since. */
export function repeatedEvent(store: Store, tx: Tx, principal: string, key: string, args: (message: Message) => string): Sent | undefined {
  const receipt = receiptOf(tx, principal, "send", key, store.now());
  const message = receipt?.message ? findMessage(tx, receipt.message) : undefined;
  if (!receipt || !message || args(message) !== receipt.args) return undefined;
  return repeated(store, tx, receipt, principal, key, receipt.args);
}

function placeInChain(tx: Tx, { sender, target }: SendRequest, now: number): { chain: string; hop: number } {
  if (target === sender.node) throw new Refusal("loop_detected", "A session cannot send to itself.", { guard: "self_send" });
  const fresh = (hop: number) => {
    const chain = `chain-${randomUUID()}`;
    tx.run("INSERT INTO chains (id, expires_at) VALUES (?, ?)", chain, now + limits.chainLifeMs);
    return { chain, hop };
  };
  if (sender.cause === undefined) return fresh(1);
  const cause = findMessage(tx, sender.cause);
  if (!cause || cause.target !== sender.node || cause.state === "queued" || cause.state === "refused")
    throw new Refusal("invalid_arguments", "The message this one follows from never reached the sender.", { guard: "unknown_cause" });
  // Sessions may answer each other as long as they like. A chain older than a week goes on under a new one, still counting.
  const alive = (number(tx.one("SELECT expires_at FROM chains WHERE id = ?", cause.chain)?.expires_at) ?? 0) > now;
  return alive ? { chain: cause.chain, hop: cause.hop + 1 } : fresh(cause.hop + 1);
}
function spend(tx: Tx, { sender, target }: SendRequest, now: number): void {
  const bucket = sender.bucket ?? sender.principal;
  const held = tx.one("SELECT tokens, at FROM buckets WHERE sender = ? AND target = ?", bucket, target);
  const tokens = held ? Math.min(limits.bucketSize, Number(held.tokens) + Math.max(0, now - Number(held.at)) / limits.bucketRefillMs) : limits.bucketSize;
  if (tokens < 1)
    throw new Refusal("overloaded", "Too many messages to this session in a short time.", { budget: "pair_rate", retry_after_ms: Math.ceil((1 - tokens) * limits.bucketRefillMs) });
  tx.run("INSERT INTO buckets (sender, target, tokens, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET tokens = excluded.tokens, at = excluded.at", bucket, target, tokens - 1, now);
}

/** Messages that wait for a session past their time will not be taken any more, whether it ever opens again or not. */
const expire = (tx: Tx, now: number, target?: string): number =>
  tx.run(
    `UPDATE messages SET state = 'refused', reason = 'expired', changed_at = ? WHERE id IN (SELECT id FROM messages WHERE state = 'queued' AND expires_at <= ? ${target === undefined ? "" : "AND target = ?"} LIMIT ?)`,
    ...[now, now, ...(target === undefined ? [] : [target]), limits.sweepRows],
  );
/** Marks of dead processes that hold expired messages of a session. Nobody will finish those, so they take no room. */
async function deadHolders(store: Store, target: string, now: number): Promise<string[]> {
  const marks = await store.read((tx) => tx.all("SELECT DISTINCT claimed_by FROM messages WHERE target = ? AND state IN ('admitting','admitted') AND expires_at <= ?", target, now));
  const dead: string[] = [];
  for (const { claimed_by } of marks) {
    const holder = readHolder(claimed_by as string | null);
    if (holder && (await gone(holder))) dead.push(String(claimed_by));
  }
  return dead;
}

/**
 * One collapse_key leaves at most one message of a sender that has not reached the session: a newer one replaces what still
 * waits, and is itself left out when the session has already taken the earlier one, which cannot be taken back.
 */
function collapse(tx: Tx, { sender, target, collapse_key }: SendRequest, now: number): Message | undefined {
  if (collapse_key === undefined) return undefined;
  const earlier = tx.all(`SELECT * FROM messages WHERE target = ? AND sender = ? AND collapse_key = ? AND state IN ${openStates} ORDER BY seq`, target, sender.principal, collapse_key).map(fromRow);
  const taken = earlier.find((message) => message.state !== "queued");
  if (taken) return taken;
  for (const { id } of earlier) withdraw(tx, id, "superseded", now);
  return undefined;
}
/** Refuses a message that still waits. A repeated call of its send learns that, not the queue position it was first told. */
function withdraw(tx: Tx, id: string, reason: Reason, now: number, states = "('queued')"): boolean {
  if (tx.run(`UPDATE messages SET state = 'refused', reason = ?, changed_at = ? WHERE id = ? AND state IN ${states}`, reason, now, id) === 0) return false;
  tx.run("UPDATE receipts SET state = 'done', result = ? WHERE operation = 'send' AND message = ?", JSON.stringify(sentResult(tx, findMessage(tx, id)!, false, true)), id);
  return true;
}

/** Writes a message with its receipt and spends the budgets, all or nothing. A repeated call gets the answer of the first. */
export async function enqueue(store: Store, request: SendRequest): Promise<{ fresh: string } | { settled: Sent }> {
  const { sender, target, body, mode, key } = request;
  const now = store.now();
  const bytes = Buffer.byteLength(body);
  const author = "author" in sender.origin ? sender.origin.author : undefined;
  const args = sendArguments(request, sender.binding, author);
  const dead = await deadHolders(store, target, now);
  return store.write((tx) => {
    const receipt = receiptOf(tx, sender.principal, "send", key, now);
    if (receipt) return { settled: repeated(store, tx, receipt, sender.principal, key, args) };
    let expires = now + limits.messageLifeMs;
    if (sender.binding) {
      const binding = tx.one("SELECT revision, status, session, inbound, expires_at FROM bindings WHERE id = ?", sender.binding.id);
      const end = number(binding?.expires_at);
      if (binding?.status !== "active" || binding.revision !== sender.binding.revision || binding.session !== target || binding.inbound !== 1 || (end !== null && end <= now))
        throw new Refusal("binding_inactive", "The binding no longer leads to this session.", { binding_id: sender.binding.id });
      if (end !== null) expires = Math.min(expires, end);
    }
    expire(tx, now, target);
    const holding = collapse(tx, request, now);
    if (holding) {
      const result = sentResult(tx, holding, false, true);
      const answer = result.kind === "ok" ? { ...result, collapsed: true as const } : result;
      tx.run(
        "INSERT INTO receipts (principal, operation, key, args, state, instance, message, result, expires_at) VALUES (?, 'send', ?, ?, 'done', ?, ?, ?, ?)",
        ...[sender.principal, key, args, store.instance, holding.id, JSON.stringify(answer), now + limits.keepMs],
      );
      return { settled: answer };
    }
    // Steering has room of its own, so that what waits for the end of a turn never keeps a steer out.
    const lane = mode === "steer" ? { messages: limits.steerMessages, bytes: limits.steerBytes, filter: "mode = 'steer'" } : { messages: limits.backlogMessages, bytes: limits.backlogBytes, filter: "mode <> 'steer'" };
    const load = tx.one(
      `SELECT count(*) AS n, coalesce(sum(bytes), 0) AS size FROM messages WHERE target = ? AND ${lane.filter} AND state IN ${openStates} AND NOT (expires_at <= ? AND coalesce(claimed_by, '') IN (${dead.map(() => "?").join(",")}))`,
      ...[target, now, ...dead],
    );
    const held = Number(load?.n);
    if (held >= lane.messages || (held > 0 && Number(load?.size) + bytes > lane.bytes))
      throw new Refusal("queue_full", "Too much is already waiting for this session.", { lane: mode === "steer" ? "steer" : "follow_up", max_messages: lane.messages, max_bytes: lane.bytes });
    const { chain, hop } = placeInChain(tx, request, now);
    spend(tx, request, now);
    const seq = Number(tx.one("INSERT INTO sessions (id, last_seq) VALUES (?, 1) ON CONFLICT DO UPDATE SET last_seq = last_seq + 1 RETURNING last_seq", target)?.last_seq);
    const id = randomUUID();
    tx.run(
      `INSERT INTO messages (id, target, seq, sender, sender_turn, actor, origin, chain, hop, body, bytes, mode, expected_turn, state, binding, binding_revision, created_at, changed_at, expires_at, collapse_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
      ...[id, target, seq, sender.principal, sender.turn ?? null, sender.actor, JSON.stringify(sender.origin), chain, hop, body, bytes, mode, request.expected_turn ?? null],
      ...[sender.binding?.id ?? null, sender.binding?.revision ?? null, now, now, expires, request.collapse_key ?? null],
    );
    tx.run("INSERT INTO receipts (principal, operation, key, args, state, instance, message, expires_at) VALUES (?, 'send', ?, ?, 'begun', ?, ?, ?)", sender.principal, key, args, store.instance, id, now + limits.keepMs);
    sweep(store, tx);
    return { fresh: id };
  }, limits.sendLockWaitMs);
}
/** Reads what became of a message and keeps it as the answer for a repeated call. */
export const settleSend = (store: Store, request: SendRequest, id: string, offline: boolean): Promise<Sent> =>
  store.write((tx) => {
    const message = findMessage(tx, id);
    if (!message) throw new Refusal("internal_error", `Message ${id} disappeared.`);
    const result = sentResult(tx, message, offline);
    settleReceipt(tx, request.sender.principal, "send", request.key, result);
    return result;
  });

/** Runs a change of another kind once per key. Without a key it simply runs. */
export async function once<T extends object>(store: Store, principal: string, operation: string, key: string | undefined, args: unknown, work: () => Promise<Outcome<T>>): Promise<Outcome<T & { deduplicated: boolean }>> {
  const finish = (result: Outcome<T>, deduplicated: boolean) => (result.kind === "ok" ? { ...result, deduplicated } : result);
  if (key === undefined) return finish(await work(), false);
  const now = store.now();
  const print = fingerprint(args);
  const earlier = await store.write((tx): Outcome<T> | undefined => {
    const receipt = receiptOf(tx, principal, operation, key, now);
    if (!receipt) {
      tx.run("INSERT INTO receipts (principal, operation, key, args, state, instance, expires_at) VALUES (?, ?, ?, ?, 'begun', ?, ?)", principal, operation, key, print, store.instance, now + limits.keepMs);
      sweep(store, tx);
      return undefined;
    }
    if (receipt.args !== print) return fail("idempotency_conflict", "This key was used before with other arguments.");
    if (receipt.state === "done") return JSON.parse(receipt.result!) as Outcome<T>;
    if (receipt.state === "begun" && receipt.instance === store.instance) return fail("idempotency_in_progress", "The same call is still running.");
    tx.run("UPDATE receipts SET state = 'unclear' WHERE principal = ? AND operation = ? AND key = ?", principal, operation, key);
    return fail("idempotency_uncertain", "An earlier call with this key did not record how it ended.", receipt.note ? { note: receipt.note } : undefined);
  });
  if (earlier) return finish(earlier, true);
  try {
    const result = await work();
    // A refused call changed nothing, so its key stays free.
    await store.write((tx) =>
      result.kind === "ok" ? settleReceipt(tx, principal, operation, key, result) : tx.run("DELETE FROM receipts WHERE principal = ? AND operation = ? AND key = ?", principal, operation, key),
    );
    return finish(result, false);
  } catch (error) {
    if (error instanceof Refusal || error instanceof LockWait) {
      await store.write((tx) => tx.run("DELETE FROM receipts WHERE principal = ? AND operation = ? AND key = ?", principal, operation, key)).catch(() => {});
      throw error;
    }
    // It may have taken effect before it failed, so the key is not free again.
    await store.write((tx) => tx.run("UPDATE receipts SET state = 'unclear', note = ? WHERE principal = ? AND operation = ? AND key = ?", String(error), principal, operation, key)).catch(() => {});
    throw error;
  }
}

/** What this process knows about the messages it handed to its session. */
export interface Ledger {
  /** Handed over, not yet part of the conversation. */
  pending: ReadonlySet<string>;
  /** Part of the conversation. */
  seen: ReadonlySet<string>;
}
/** Puts a message back among those that wait. The turn a steering one was meant for is gone, but it is still wanted. */
const release = (tx: Tx, id: string, claimed: string | null, now: number): number =>
  tx.run(
    "UPDATE messages SET state = 'queued', mode = CASE mode WHEN 'steer' THEN 'auto' ELSE mode END, expected_turn = NULL, claimed_by = NULL, lane = NULL, outcome = NULL, turn = NULL, changed_at = ? WHERE id = ? AND claimed_by IS ? AND state <> 'applied'",
    ...[now, id, claimed],
  );
/** A process lets go of a session: what the conversation holds is done, the rest waits for whoever opens it next. */
export function handBack(tx: Tx, target: string, self: Holder, seen: ReadonlySet<string>, now: number): void {
  const mark = JSON.stringify(self);
  for (const { id } of tx.all("SELECT id FROM messages WHERE target = ? AND state IN ('admitting','admitted') AND claimed_by = ?", target, mark))
    if (seen.has(String(id))) tx.run("UPDATE messages SET state = 'applied', changed_at = ? WHERE id = ?", now, id!);
    else release(tx, String(id), mark, now);
}

/**
 * The receiver's look at its messages: settles what is done, takes back what a dead process had claimed, drops what is too
 * old, and returns the rest in order. `inFile` tells whether the saved conversation holds a message.
 */
export async function reconcile(store: Store, target: string, self: Holder, ledger: Ledger, inFile: (ids: readonly string[]) => ReadonlySet<string>): Promise<Message[]> {
  const mine = (holder: Holder | undefined) => holder?.instance === self.instance && holder.pid === self.pid;
  const waiting = await store.read((tx) => tx.all(`SELECT * FROM messages WHERE target = ? AND state IN ${openStates} ORDER BY seq`, target).map(fromRow));
  if (waiting.length === 0) return [];
  // Slow questions are asked before the lock is taken; the claim is compared again under it.
  const verdicts = new Map<string, State>();
  const claimed = waiting.filter((message) => message.state !== "queued");
  for (const message of waiting) if (message.state === "queued" && ledger.seen.has(message.id)) verdicts.set(message.id, "applied");
  const abandoned: Message[] = [];
  const checked = new Map<string, boolean>();
  for (const message of claimed) {
    const holder = readHolder(message.claimed_by);
    if (mine(holder)) {
      const next = ledger.seen.has(message.id) ? "applied" : ledger.pending.has(message.id) ? message.state : "queued";
      if (next !== message.state) verdicts.set(message.id, next);
      continue;
    }
    if (holder && !checked.has(message.claimed_by!)) checked.set(message.claimed_by!, await gone(holder));
    if (!holder || checked.get(message.claimed_by!)) abandoned.push(message);
  }
  const written = abandoned.length > 0 ? inFile(abandoned.map((message) => message.id)) : new Set<string>();
  for (const message of abandoned) verdicts.set(message.id, written.has(message.id) ? "applied" : "queued");
  const now = store.now();
  const late = waiting.some((message) => message.state === "queued") && (await store.read((tx) => tx.one("SELECT 1 AS yes FROM messages WHERE target = ? AND state = 'queued' AND expires_at <= ?", target, now))) !== undefined;
  if (verdicts.size === 0 && !late) return waiting.filter((message) => message.state === "queued");
  return store.write((tx) => {
    for (const message of waiting) {
      const next = verdicts.get(message.id);
      if (next === "queued") release(tx, message.id, message.claimed_by, now);
      else if (next) tx.run("UPDATE messages SET state = ?, changed_at = ? WHERE id = ? AND claimed_by IS ?", next, now, message.id, message.claimed_by);
    }
    expire(tx, now, target);
    return tx.all("SELECT * FROM messages WHERE target = ? AND state = 'queued' ORDER BY seq", target).map(fromRow);
  });
}
/**
 * Takes a message for this process. False when somebody else was faster, when it is no longer wanted, or when the session
 * is by now registered under another mark than `mark`: then the user looks at it in another process.
 */
export const claim = (store: Store, id: string, self: Holder, mark: string | null, lane: "steer" | "follow_up"): Promise<boolean> =>
  store.write(
    (tx) =>
      tx.run(
        "UPDATE messages SET state = 'admitting', claimed_by = ?, lane = ?, changed_at = ? WHERE id = ? AND state = 'queued' AND EXISTS (SELECT 1 FROM sessions WHERE id = messages.target AND holder IS ?)",
        ...[JSON.stringify(self), lane, store.now(), id, mark],
      ) === 1,
  );
/** An open session still wants what it holds back, however long its user takes. A binding's own end stays the end. */
export const keepWaiting = (store: Store, target: string, mark: string): Promise<number> =>
  store.write((tx) => {
    const until = store.now() + limits.messageLifeMs;
    return tx.run(
      `UPDATE messages SET expires_at = max(expires_at, min(?, coalesce((SELECT expires_at FROM bindings WHERE id = messages.binding), ?)))
       WHERE target = ? AND state = 'queued' AND EXISTS (SELECT 1 FROM sessions WHERE id = messages.target AND holder = ?)`,
      ...[until, until, target, mark],
    );
  });
/** What became of a message, for the one who sent it. */
export interface Fate {
  delivery_id: string;
  state: "pending" | "admitted" | "applied" | "refused" | "outcome_unavailable";
  reason?: string;
  turn_id?: string;
}
export const fateOf = (store: Store, id: string, sender: string): Promise<{ target: string; fate: Fate } | undefined> =>
  store.read((tx) => {
    const message = findMessage(tx, id);
    if (message?.sender !== sender) return undefined;
    const state = message.state === "queued" || message.state === "admitting" ? "pending" : message.state;
    return { target: message.target, fate: { delivery_id: id, state, ...(message.reason === null ? {} : { reason: message.reason }), ...(message.turn === null ? {} : { turn_id: String(message.turn) }) } };
  });
/** Whether a message of this sender to the session has yet to reach its conversation. */
export const undelivered = (store: Store, target: string, sender: string): Promise<boolean> =>
  store.read(
    (tx) => tx.one("SELECT 1 AS yes FROM messages WHERE target = ? AND sender = ? AND (state = 'admitting' OR (state = 'queued' AND expires_at > ?)) LIMIT 1", target, sender, store.now()) !== undefined,
  );
export const admitted = (store: Store, id: string, self: Holder, outcome: "started" | "steered" | "queued", turn: number): Promise<number> =>
  store.write((tx) => tx.run("UPDATE messages SET state = 'admitted', outcome = ?, turn = ?, changed_at = ? WHERE id = ? AND state = 'admitting' AND claimed_by = ?", outcome, turn, store.now(), id, JSON.stringify(self)));
export const refuse = (store: Store, id: string, reason: Reason): Promise<number> =>
  store.write((tx) => tx.run("UPDATE messages SET state = 'refused', reason = ?, changed_at = ? WHERE id = ? AND state = 'queued'", reason, store.now(), id));

/** What became of a message that its sender wants back. Only one of the receiver's claim and this takes a waiting one. */
export const retract = (store: Store, id: string): Promise<boolean> => store.write((tx) => withdraw(tx, id, "retracted", store.now()));
/**
 * Messages of a session that its conversation does not hold yet. `handed`: also those given to the engine already, which
 * the conversation takes in during the running turn.
 */
export const unread = (store: Store, target: string, read: ReadonlySet<string>, handed: boolean): Promise<string[]> =>
  store.read((tx) =>
    tx
      .all(`SELECT id FROM messages WHERE target = ? AND state IN ${handed ? openStates : "('queued','admitting')"} AND NOT (state = 'queued' AND expires_at <= ?) ORDER BY seq`, target, store.now())
      .map((row) => String(row.id))
      .filter((id) => !read.has(id)),
  );
/** Refuses messages of a session that is being closed, those taken already included. Answers the ids it refused. */
export const dropFor = (store: Store, target: string, ids: readonly string[]): Promise<string[]> =>
  store.write((tx) =>
    ids.filter((id) => findMessage(tx, id)?.target === target && withdraw(tx, id, "target_closed", store.now(), openStates)),
  );

const nextSweep = new WeakMap<Store, number>();
/** Removes what nobody can ask for any more, a bounded number of rows at a time, inside a change that happens anyway. */
export function sweep(store: Store, tx: Tx): void {
  const now = store.now();
  if (now < (nextSweep.get(store) ?? 0)) return;
  const old = now - limits.keepMs;
  const batch = limits.sweepRows;
  const removed = [
    expire(tx, now),
    tx.run("DELETE FROM receipts WHERE rowid IN (SELECT rowid FROM receipts WHERE expires_at <= ? LIMIT ?)", now, batch),
    ...tx
      .all("SELECT id FROM messages m WHERE state IN ('applied','refused') AND changed_at <= ? AND NOT EXISTS (SELECT 1 FROM receipts WHERE message = m.id) LIMIT ?", old, batch)
      .map(({ id }) => {
        tx.after(() => rmSync(join(store.dir, "bodies", `${id}.txt`), { force: true }));
        return tx.run("DELETE FROM messages WHERE id = ?", id!);
      })
      .reduce<number[]>(([sum = 0], count) => [sum + count], [0]),
    tx.run("DELETE FROM links WHERE chain IN (SELECT id FROM chains WHERE expires_at <= ? LIMIT ?)", now, batch),
    tx.run("DELETE FROM chains WHERE id IN (SELECT id FROM chains WHERE expires_at <= ? LIMIT ?)", now, batch),
    // A bucket this old is full again, just like a missing one.
    tx.run("DELETE FROM buckets WHERE at <= ?", now - limits.bucketSize * limits.bucketRefillMs),
    tx.run("DELETE FROM outbox WHERE cursor IN (SELECT cursor FROM outbox WHERE state = 'acked' AND acked_at <= ? LIMIT ?)", old, batch),
    tx.run("DELETE FROM outbox WHERE binding IN (SELECT id FROM bindings WHERE status <> 'active' AND updated_at <= ? LIMIT ?)", old, batch),
    tx.run(
      `DELETE FROM bindings WHERE id IN (SELECT id FROM bindings b WHERE status <> 'active' AND updated_at <= ? AND NOT EXISTS (SELECT 1 FROM outbox WHERE binding = b.id)
       AND NOT EXISTS (SELECT 1 FROM messages WHERE binding = b.id AND state IN ${openStates}) LIMIT ?)`,
      old,
      batch,
    ),
    tx.run("DELETE FROM cursors WHERE binding NOT IN (SELECT id FROM bindings)"),
    tx.run("DELETE FROM arms WHERE binding NOT IN (SELECT id FROM bindings WHERE status = 'active')"),
    tx.run(
      // A session without a terminal stays known for a month after its last start, so that a message can start it again.
      `DELETE FROM sessions WHERE id IN (SELECT id FROM sessions s WHERE socket IS NULL AND NOT EXISTS (SELECT 1 FROM messages WHERE target = s.id)
       AND NOT EXISTS (SELECT 1 FROM bindings WHERE session = s.id) AND NOT EXISTS (SELECT 1 FROM outbox WHERE session = s.id)
       AND NOT (launch IS NOT NULL AND coalesce(opened_at, 0) > ?) LIMIT ?)`,
      old,
      batch,
    ),
  ];
  const due = removed.some((count) => count >= batch) ? now : now + limits.sweepEveryMs;
  tx.after(() => nextSweep.set(store, due));
}
