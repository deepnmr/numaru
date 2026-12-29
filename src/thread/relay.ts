// A session bound to a conversation somewhere else: a chat, a page, any program that carries text. Nothing here speaks to a
// platform. A connecting program reads the outbox of a binding, posts it, acknowledges it, and hands back what people wrote.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { outsideCall } from "../core/call-signal.ts";
import { number, text, touchOutbox, type Row, type Store, type Tx } from "./db.ts";
import { fail, LockWait, Refusal, type Outcome } from "./errors.ts";
import * as limits from "./limits.ts";
import { once, openStates, repeatedEvent, sendArguments, type Author, type Mode, type SendRequest, type Sent } from "./messages.ts";

export const platforms = ["discord", "telegram", "slack", "notion", "feishu", "herdr", "custom", "whatsapp"] as const;
export const events = ["milestone", "report", "question", "completion"] as const;
export const requestKinds = ["question", "select", "confirm", "input", "editor"] as const;
export const statuses = ["active", "detached", "expired"] as const;
export type Event = (typeof events)[number];
export type RequestKind = (typeof requestKinds)[number];
export type RunOutcome = "completed" | "failed" | "cancelled";

export interface Binding {
  schema_version: 1;
  binding_id: string;
  revision: number;
  status: (typeof statuses)[number];
  platform: string;
  account_id: string;
  chat_id: string;
  thread_id: string;
  root_message_id: string | null;
  progress_message_id: string | null;
  session_realm_id: string;
  session_durable_id: string;
  direction: { inbound: boolean; outbound: boolean };
  inbound_mode: "auto" | "follow_up";
  outbound_events: Event[];
  policy_id: string;
  created_at: string;
  updated_at: string;
  lease_started_at: string;
  ttl_seconds: number | null;
  expires_at: string | null;
}
export interface BindInput {
  platform: string;
  account_id: string;
  chat_id: string;
  thread_id?: string | undefined;
  root_message_id?: string | undefined;
  progress_message_id?: string | undefined;
  direction?: { inbound: boolean; outbound: boolean } | undefined;
  inbound_mode?: string | undefined;
  outbound_events?: readonly string[] | undefined;
  policy_id?: string | undefined;
  ttl_seconds?: number | null | undefined;
}
export interface OutboxRow {
  cursor: number;
  binding_id: string;
  revision: number;
  event: Event;
  text: string;
  state: "pending" | "acked";
  created_at: string;
  edit_message_id: string | null;
  provider_message_id: string | null;
  reply_token: string | null;
  question_state: "pending" | "answered" | null;
  answer_state: "in_flight" | "delivered" | null;
  outcome: RunOutcome | null;
  answered_by: Author | null;
}
export interface ReportInput {
  session: string;
  binding_id?: string | undefined;
  /** Messages the present answer is for: they decide where a report without a binding goes. */
  origins?: readonly string[];
  /** The same answer is also for something typed into the session itself. */
  typed?: boolean;
  event: Event;
  text: string;
  request_id?: string | undefined;
  request_kind?: RequestKind | undefined;
}
/** What the session made of an answer. `reason` says why it did not take it. */
export type HandOver = { taken: true } | { taken: false; reason: "closed" | "already_resolved" | "unreadable" | "sender_not_allowed" };
export interface RelayPorts {
  /** Gives an answer to the session that asked. Throws when the session cannot be reached. */
  hand(session: string, answer: { request_id: string; kind: RequestKind | null; text: string; author: Author | null; via: "binding" }): Promise<HandOver>;
  send(request: SendRequest): Promise<Sent>;
}

const iso = (value: number) => new Date(value).toISOString();
// Control characters and line separators would let a name break out of the one line it is shown in.
// oxlint-disable-next-line no-control-regex
const broken = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
function label(name: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 256 || broken.test(value))
    throw new Refusal("invalid_arguments", `${name} must be one line of 1 to 256 characters.`);
  return value.trim();
}
export function checkAuthor(author: Author | undefined): Author | undefined {
  return (
    author && {
      platform_user_id: label("author.platform_user_id", author.platform_user_id),
      display: label("author.display", author.display),
      ...(author.user_id === undefined ? {} : { user_id: label("author.user_id", author.user_id) }),
    }
  );
}
function checkText(value: string): void {
  const size = Buffer.byteLength(value);
  if (size > limits.relayTextBytes) throw new Refusal("message_too_large", `The text has ${size} bytes; ${limits.relayTextBytes} is the limit.`);
}
const oneOf = <T extends string>(name: string, value: string, allowed: readonly T[]): T => {
  if (!(allowed as readonly string[]).includes(value)) throw new Refusal("invalid_arguments", `${name} must be one of: ${allowed.join(", ")}.`);
  return value as T;
};

/** Why an answer other than no to a question about permission was not handed on. */
export const notAllowed = "Only the person may approve a question about permission; a chat or another program can only refuse it. Nothing was sent.";

const yes = ["yes", "y", "true"];
const no = ["no", "n", "false"];
/** Reads yes or no; undefined for anything else. */
export function decision(value: string): boolean | undefined {
  const word = value.trim().toLowerCase();
  return yes.includes(word) ? true : no.includes(word) ? false : undefined;
}
/** Why a question of this kind cannot take the text, or undefined when it can. */
function unfit(kind: RequestKind | null, value: string): string | undefined {
  if (kind === "input" || kind === "editor") return undefined;
  if (kind === "confirm") return decision(value) === undefined ? "This question takes yes or no." : undefined;
  return value.replace(/[\s\p{Cf}]/gu, "") === "" ? "The answer is empty." : undefined;
}

interface Token {
  binding: string;
  revision: number;
  session: string;
  holder: string | null;
  request: string;
}
const secretOf = (tx: Tx) => String(tx.one("SELECT value FROM meta WHERE key = 'secret'")!.value);
const seal = (secret: string, payload: string) => createHmac("sha256", secret).update(`answer:${payload}`).digest("base64url");
function mint(tx: Tx, token: Token): string {
  const payload = Buffer.from(JSON.stringify({ ...token, nonce: randomUUID() })).toString("base64url");
  return `nt1.${payload}.${seal(secretOf(tx), payload)}`;
}
function openToken(tx: Tx, token: string): Token {
  const [version, payload = "", mark = ""] = token.split(".");
  const expected = Buffer.from(seal(secretOf(tx), payload));
  const given = Buffer.from(mark);
  if (version !== "nt1" || expected.length !== given.length || !timingSafeEqual(expected, given)) throw new Refusal("invalid_arguments", "This reply token was not issued here.");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Token;
}

const toBinding = (tx: Tx, row: Row): Binding => ({
  schema_version: 1,
  binding_id: String(row.id),
  revision: Number(row.revision),
  status: row.status as Binding["status"],
  platform: String(row.platform),
  account_id: String(row.account),
  chat_id: String(row.chat),
  thread_id: String(row.thread),
  root_message_id: text(row.root_message),
  progress_message_id: text(row.progress_message),
  session_realm_id: String(tx.one("SELECT value FROM meta WHERE key = 'realm'")!.value),
  session_durable_id: String(row.session),
  direction: { inbound: row.inbound === 1, outbound: row.outbound === 1 },
  inbound_mode: row.inbound_mode as Binding["inbound_mode"],
  outbound_events: JSON.parse(String(row.events)) as Event[],
  policy_id: String(row.policy),
  created_at: iso(Number(row.created_at)),
  updated_at: iso(Number(row.updated_at)),
  lease_started_at: iso(Number(row.lease_at)),
  ttl_seconds: number(row.ttl),
  expires_at: row.expires_at === null ? null : iso(Number(row.expires_at)),
});
const expire = (tx: Tx, now: number) => tx.run("UPDATE bindings SET status = 'expired', updated_at = ? WHERE status = 'active' AND expires_at <= ?", now, now);
function get(tx: Tx, id: string): Binding {
  const row = tx.one("SELECT * FROM bindings WHERE id = ?", id);
  if (!row) throw new Refusal("not_found", "There is no binding with this id.", { binding_id: id }, "Look the id up with thread_bindings.");
  return toBinding(tx, row);
}
function expectRevision(binding: Binding, revision: number): void {
  if (binding.revision !== revision) throw new Refusal("stale_revision", "The binding has changed since then.", { binding_id: binding.binding_id, revision: binding.revision });
}
const holderOf = (tx: Tx, session: string) => text(tx.one("SELECT holder FROM sessions WHERE id = ?", session)?.holder);

/** Where a report goes that names no binding: to the chat the present answer is for. It refuses rather than guess. */
function destination(tx: Tx, { session, origins = [], typed }: ReportInput): string {
  const asked = [
    ...new Set(origins.flatMap((id) => text(tx.one("SELECT binding FROM messages WHERE id = ? AND target = ?", id, session)?.binding) ?? [])),
  ];
  const own = tx.all("SELECT id FROM bindings WHERE session = ? AND status = 'active' AND outbound = 1 ORDER BY seq", session).map((row) => String(row.id));
  if (asked.length > 1) throw new Refusal("invalid_arguments", "This answer is for messages of several chats. Name the binding_id.", { binding_ids: asked });
  if (asked[0] !== undefined) {
    if (typed && own.some((id) => id !== asked[0])) throw new Refusal("invalid_arguments", "This answer is for a chat and for the user of this session at once. Name the binding_id.", { binding_ids: own });
    return asked[0];
  }
  if (own.length === 1) return own[0]!;
  throw new Refusal("invalid_arguments", own.length === 0 ? "This session is bound to no chat that takes reports." : "This session is bound to several chats. Name the binding_id.", { binding_ids: own });
}

export function createRelay(store: Store, ports: RelayPorts) {
  const now = () => store.now();
  /** A change that has to land although nobody waits for it any more. */
  async function insist(change: (tx: Tx) => void): Promise<void> {
    try {
      await outsideCall(() => store.write(change));
    } catch (error) {
      if (!(error instanceof LockWait)) throw error;
      setTimeout(() => void insist(change).catch(() => {}), limits.lockRetryMs).unref();
    }
  }
  const put = (tx: Tx, binding: Binding, event: Event, body: string, more: { outcome?: RunOutcome; token?: string; holder?: string | null; request?: string; kind?: RequestKind | undefined } = {}): number => {
    const cursor = Number(
      tx.one(
        "INSERT INTO outbox (binding, revision, session, event, body, created_at, outcome, token, holder, request, request_kind, question) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING cursor",
        ...[binding.binding_id, binding.revision, binding.session_durable_id, event, body, now(), more.outcome ?? null],
        ...[more.token ?? null, more.holder ?? null, more.request ?? null, more.kind ?? null, event === "question" ? "pending" : null],
      )!.cursor,
    );
    touchOutbox(store, binding.binding_id, cursor);
    return cursor;
  };

  return {
    bind(principal: string, session: string, input: BindInput, key?: string): Promise<Outcome<{ binding: Binding; deduplicated: boolean }>> {
      const direction = input.direction ?? { inbound: true, outbound: true };
      if (!direction.inbound && !direction.outbound) throw new Refusal("invalid_arguments", "A binding needs a direction: inbound, outbound or both.");
      const wanted = (input.outbound_events ?? (direction.outbound ? events : [])).map((event) => oneOf("outbound_events", event, events));
      if (new Set(wanted).size !== wanted.length || (direction.outbound && wanted.length === 0)) throw new Refusal("invalid_arguments", "outbound_events must name each event once, and at least one.");
      const ttl = input.ttl_seconds === undefined ? limits.bindingTtlSeconds : input.ttl_seconds;
      if (ttl !== null && (!Number.isInteger(ttl) || ttl < 1 || ttl > limits.bindingMaxTtlSeconds))
        throw new Refusal("invalid_arguments", `ttl_seconds must be a whole number from 1 to ${limits.bindingMaxTtlSeconds}, or null for no end.`);
      const optional = (name: string, value: unknown) => (value === undefined ? null : label(name, value));
      const place = [
        oneOf("platform", input.platform, platforms),
        label("account_id", input.account_id),
        label("chat_id", input.chat_id),
        // The chat as a whole, for platforms without threads.
        label("thread_id", input.thread_id ?? "@chat"),
      ] as const;
      const rest = {
        root: optional("root_message_id", input.root_message_id),
        progress: optional("progress_message_id", input.progress_message_id),
        mode: oneOf("inbound_mode", input.inbound_mode ?? "auto", ["auto", "follow_up"]),
        events: events.filter((event) => wanted.includes(event)),
        policy: label("policy_id", input.policy_id ?? "default"),
      };
      return once(store, principal, "bind", key, { place, rest, direction, ttl, session }, () =>
        store.write((tx) => {
          const at = now();
          expire(tx, at);
          const holder = tx.one("SELECT id, revision, session FROM bindings WHERE status = 'active' AND platform = ? AND account = ? AND chat = ? AND thread = ?", ...place);
          if (holder) throw new Refusal("binding_conflict", "This chat is already bound.", { binding_id: holder.id, revision: holder.revision, session: holder.session });
          const id = `bnd-${randomUUID()}`;
          tx.run(
            `INSERT INTO bindings (id, revision, status, platform, account, chat, thread, root_message, progress_message, session, inbound, outbound, inbound_mode, events, policy, created_at, updated_at, lease_at, ttl, expires_at)
             VALUES (?, 1, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ...[id, ...place, rest.root, rest.progress, session, direction.inbound ? 1 : 0, direction.outbound ? 1 : 0, rest.mode, JSON.stringify(rest.events), rest.policy],
            ...[at, at, at, ttl, ttl === null ? null : at + ttl * 1000],
          );
          return { kind: "ok" as const, binding: get(tx, id) };
        }),
      );
    },
    unbind(principal: string, id: string, revision: number, key?: string) {
      return once(store, principal, "unbind", key, { id, revision }, () =>
        store.write((tx) => {
          expire(tx, now());
          const binding = get(tx, id);
          const open = binding.status === "active";
          if (open) {
            expectRevision(binding, revision);
            tx.run("UPDATE bindings SET status = 'detached', revision = revision + 1, updated_at = ? WHERE id = ?", now(), id);
            tx.run("DELETE FROM arms WHERE binding = ?", id);
          }
          const in_flight = tx.all(`SELECT id FROM messages WHERE binding = ? AND state IN ${openStates} ORDER BY seq`, id).map((row) => String(row.id));
          return { kind: "ok" as const, binding: get(tx, id), already_closed: !open, in_flight };
        }),
      );
    },
    /** Moves a chat to another session. What still waits for the old one is refused, not moved. */
    rebind(principal: string, id: string, revision: number, session: string, key?: string) {
      return once(store, principal, "rebind", key, { id, revision, session }, () =>
        store.write((tx) => {
          const at = now();
          expire(tx, at);
          const binding = get(tx, id);
          if (binding.status !== "active") throw new Refusal("binding_inactive", `The binding is ${binding.status}.`, { binding_id: id });
          expectRevision(binding, revision);
          if (binding.session_durable_id === session) throw new Refusal("invalid_arguments", "The chat already belongs to this session.", { binding_id: id });
          const closed = tx.all("SELECT id FROM messages WHERE binding = ? AND state = 'queued' ORDER BY seq", id).map((row) => String(row.id));
          tx.run("UPDATE messages SET state = 'refused', reason = 'binding_closed', changed_at = ? WHERE binding = ? AND state = 'queued'", at, id);
          tx.run("UPDATE bindings SET session = ?, revision = revision + 1, lease_at = ?, updated_at = ? WHERE id = ?", session, at, at, id);
          tx.run("DELETE FROM arms WHERE binding = ?", id);
          return { kind: "ok" as const, binding: get(tx, id), closed };
        }),
      );
    },
    bindings(filter: Partial<Record<"session" | "platform" | "account_id" | "chat_id" | "thread_id" | "status", string | undefined>>, cursor?: string, limit: number = limits.bindingsPage.usual) {
      // The first page fixes how far the list goes, so that a new binding does not shift the pages after it.
      const place = /^(\d+)-(\d+)$/.exec(Buffer.from(cursor ?? "", "base64url").toString("utf8"));
      if (cursor !== undefined && !place) throw new Refusal("cursor_invalid", "This cursor was not issued here.");
      const size = Math.min(Math.max(1, limit), limits.bindingsPage.most);
      return store.write((tx) => {
        expire(tx, now());
        const last = place ? Number(place[1]) : (number(tx.one("SELECT max(seq) AS seq FROM bindings")?.seq) ?? 0);
        const wanted = Object.entries({ session: filter.session, platform: filter.platform, account: filter.account_id, chat: filter.chat_id, thread: filter.thread_id, status: filter.status }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        );
        const rows = tx.all(
          `SELECT * FROM bindings WHERE seq > ? AND seq <= ?${wanted.map(([column]) => ` AND ${column} = ?`).join("")} ORDER BY seq LIMIT ?`,
          ...[place ? Number(place[2]) : 0, last, ...wanted.map(([, value]) => value), size + 1],
        );
        const page = rows.slice(0, size);
        return {
          kind: "ok" as const,
          bindings: page.map((row) => toBinding(tx, row)),
          next_cursor: rows.length > size ? Buffer.from(`${last}-${Number(page.at(-1)!.seq)}`).toString("base64url") : null,
        };
      });
    },
    report(principal: string, input: ReportInput, key?: string) {
      checkText(input.text);
      if (input.request_kind !== undefined && input.event !== "question") throw new Refusal("invalid_arguments", "Only a question has a request_kind.");
      if (input.event === "question" && !input.request_id) throw new Refusal("invalid_arguments", "A question needs the request_id of what the session waits for.");
      const { event, text: body } = input;
      return once(store, principal, "report", key, input, () =>
        store.write((tx) => {
          expire(tx, now());
          const binding = get(tx, input.binding_id ?? destination(tx, input));
          const id = binding.binding_id;
          if (binding.session_durable_id !== input.session) throw new Refusal("scope_denied", "This binding belongs to another session.", { binding_id: id }, "Report through a binding of this session.");
          if (binding.status !== "active") throw new Refusal("binding_inactive", `The binding is ${binding.status}.`, { binding_id: id });
          if (!binding.direction.outbound || !binding.outbound_events.includes(event))
            throw new Refusal("unsupported", `The chat takes no ${event} reports.`, { binding_id: id, outbound_events: binding.outbound_events }, "Report only the events the binding lists.");
          const done = { kind: "ok" as const, binding_id: id, revision: binding.revision, event, cursor: null as number | null, reply_token: null as string | null, armed: false };
          if (event === "completion") {
            tx.run("INSERT INTO arms (session, binding, revision, body) VALUES (?, ?, ?, ?)", input.session, id, binding.revision, body);
            return { ...done, armed: true };
          }
          if (event !== "question") return { ...done, cursor: put(tx, binding, event, body) };
          const holder = holderOf(tx, input.session);
          const request = input.request_id!;
          const token = mint(tx, { binding: id, revision: binding.revision, session: input.session, holder, request });
          return { ...done, cursor: put(tx, binding, event, body, { token, holder, request, kind: input.request_kind }), reply_token: token };
        }),
      );
    },
    outbox(id: string, after?: number, limit: number = limits.outboxPage.usual) {
      return store.write((tx) => {
        expire(tx, now());
        const binding = get(tx, id);
        const acked = number(tx.one("SELECT acked FROM cursors WHERE binding = ?", id)?.acked) ?? 0;
        const from = after ?? acked;
        const rows = tx.all("SELECT * FROM outbox WHERE binding = ? AND cursor > ? ORDER BY cursor LIMIT ?", id, from, Math.min(Math.max(1, limit), limits.outboxPage.most)).map(
          (row): OutboxRow => ({
            cursor: Number(row.cursor),
            binding_id: id,
            revision: Number(row.revision),
            event: row.event as Event,
            text: String(row.body),
            state: row.state as OutboxRow["state"],
            created_at: iso(Number(row.created_at)),
            edit_message_id: row.event === "milestone" ? binding.progress_message_id : null,
            provider_message_id: text(row.provider_message),
            reply_token: text(row.token),
            question_state: row.question as OutboxRow["question_state"],
            answer_state: row.handover as OutboxRow["answer_state"],
            outcome: row.outcome as OutboxRow["outcome"],
            answered_by: row.answered_by === null ? null : (JSON.parse(String(row.answered_by)) as Author),
          }),
        );
        return { kind: "ok" as const, binding_id: id, revision: binding.revision, status: binding.status, rows, next_cursor: rows.at(-1)?.cursor ?? from, acked_cursor: acked };
      });
    },
    ack(id: string, cursor: number, provider?: string) {
      const posted = provider === undefined ? undefined : label("provider_message_id", provider);
      return store.write((tx) => {
        const binding = get(tx, id);
        const acked = number(tx.one("SELECT acked FROM cursors WHERE binding = ?", id)?.acked) ?? 0;
        if (cursor <= acked) return { kind: "ok" as const, binding_id: id, acked_cursor: acked, changed: false };
        const row = tx.one("SELECT event FROM outbox WHERE binding = ? AND cursor = ?", id, cursor);
        // Cursors count over all bindings: one that belongs to another chat would acknowledge rows nobody has read.
        if (!row) throw new Refusal("cursor_invalid", "No report of this binding has this cursor.", { binding_id: id });
        tx.run("UPDATE outbox SET state = 'acked', acked_at = ? WHERE binding = ? AND cursor <= ? AND state = 'pending'", now(), id, cursor);
        tx.run("INSERT INTO cursors (binding, acked) VALUES (?, ?) ON CONFLICT DO UPDATE SET acked = excluded.acked", id, cursor);
        if (posted !== undefined) {
          tx.run("UPDATE outbox SET provider_message = ? WHERE cursor = ?", posted, cursor);
          if (row.event === "milestone" && binding.progress_message_id === null) tx.run("UPDATE bindings SET progress_message = ?, updated_at = ? WHERE id = ?", posted, now(), id);
        }
        return { kind: "ok" as const, binding_id: id, acked_cursor: cursor, changed: true };
      });
    },
    /** `id` is the binding the answer arrived through, as the connecting program knows it; the token names the one that asked. */
    async answer(id: string, token: string, body: string, given?: Author): Promise<Outcome<{ binding_id: string; cursor: number; session_durable_id: string; answered_by: Author | null }>> {
      checkText(body);
      const author = checkAuthor(given) ?? null;
      const signed = author && JSON.stringify(author);
      const at = now();
      const taken = await store.write((tx) => {
        expire(tx, at);
        const asked = openToken(tx, token);
        if (asked.binding !== id) throw new Refusal("binding_mismatch", "The answer came through another binding than the question.", { binding_id: id });
        const row = tx.one("SELECT * FROM outbox WHERE token = ?", token);
        if (!row) throw new Refusal("not_found", "The question is no longer kept.");
        const cursor = Number(row.cursor);
        const answered = row.question === "answered";
        const stuck = answered && row.handover === "in_flight" && Number(row.answered_at) + limits.answerHandoverMs <= at;
        if (answered && row.handover === "in_flight" && !stuck) throw new Refusal("answer_in_progress", "Another answer is being handed to the session.", { cursor });
        if (answered && !stuck) throw new Refusal("already_answered", row.answer === null ? "The session no longer waits for this question." : "The question has its answer.", { cursor });
        const kind = text(row.request_kind) as RequestKind | null;
        const problem = unfit(kind, body);
        if (problem) throw new Refusal("invalid_arguments", problem, { request_kind: kind });
        const binding = get(tx, id);
        if (binding.status !== "active" || binding.revision !== asked.revision || holderOf(tx, asked.session) !== asked.holder)
          throw new Refusal("stale_token", "The binding or the session has changed since the question.", { binding_id: id });
        tx.run("UPDATE outbox SET question = 'answered', handover = 'in_flight', answer = ?, answered_at = ?, answered_by = ? WHERE cursor = ?", body, at, signed, cursor);
        return { cursor, kind, session: asked.session, request: asked.request, earlier: stuck ? { answer: row.answer!, at: row.answered_at!, by: row.answered_by! } : undefined };
      });
      const { cursor, session } = taken;
      const mark = (tx: Tx, set: string, ...values: (string | number | null)[]) => {
        // Only the claim made above is touched; somebody else may have taken the question over meanwhile.
        if (tx.run(`UPDATE outbox SET ${set} WHERE cursor = ? AND handover = 'in_flight' AND answered_at = ?`, ...values, cursor, at) === 1) touchOutbox(store, id, cursor);
      };
      const reopen = () => insist((tx) => mark(tx, "question = 'pending', handover = NULL, answer = NULL, answered_at = NULL, answered_by = NULL"));
      let result: HandOver;
      try {
        result = await ports.hand(session, { request_id: taken.request, kind: taken.kind, text: body, author, via: "binding" });
      } catch (error) {
        await reopen();
        return fail("host_unavailable", `The session that asked could not be reached: ${error instanceof Error ? error.message : String(error)}`, { session });
      }
      if (result.taken) {
        // The session took this very answer, so it is recorded even when another one claimed the question since.
        await insist((tx) => {
          if (tx.run("UPDATE outbox SET question = 'answered', handover = 'delivered', answer = ?, answered_at = ?, answered_by = ? WHERE cursor = ? AND (handover IS NOT 'delivered' OR answer IS NULL)", body, at, signed, cursor) === 1)
            touchOutbox(store, id, cursor);
        });
        return { kind: "ok", binding_id: id, cursor, session_durable_id: session, answered_by: author };
      }
      if (result.reason === "unreadable") {
        await reopen();
        return fail("invalid_arguments", "The session cannot read this answer.", { session }, "Answer again in the form the question asks for.");
      }
      if (result.reason === "sender_not_allowed") {
        await reopen();
        return fail("sender_not_allowed", notAllowed, { session, request_id: taken.request });
      }
      if (taken.earlier) {
        const { answer, at: when, by } = taken.earlier;
        const known = result.reason === "already_resolved";
        await insist((tx) => mark(tx, "handover = 'delivered', answer = ?, answered_at = ?, answered_by = ?", known ? answer : null, known ? when : at, known ? by : null));
        return fail("already_answered", "The session no longer waits for this question.", { session });
      }
      await reopen();
      return fail("stale_token", "The session no longer waits for this question.", { session });
    },
    /** The session itself closed what it had asked: answered on its own screen, taken back or timed out. */
    closeQuestion: (session: string, request: string) =>
      insist((tx) => {
        for (const row of tx.all("SELECT cursor, binding FROM outbox WHERE session = ? AND request = ? AND event = 'question' AND handover IS NOT 'delivered'", session, request)) {
          tx.run("UPDATE outbox SET question = 'answered', handover = 'delivered', answer = NULL, answered_at = ?, answered_by = NULL WHERE cursor = ?", now(), row.cursor!);
          touchOutbox(store, String(row.binding), Number(row.cursor));
        }
      }),
    /** Something a person wrote in the chat. One event of the platform reaches the session once. */
    async inbound(id: string, event: string, body: string, options: { author?: Author | undefined; mode?: Mode | undefined } = {}): Promise<Sent> {
      const author = checkAuthor(options.author);
      const key = `event:${event}`;
      const principal = `binding:${id}`;
      const known = await store.write((tx) => {
        expire(tx, now());
        const binding = get(tx, id);
        const mode = options.mode ?? binding.inbound_mode;
        const before = repeatedEvent(store, tx, principal, key, (message) =>
          sendArguments({ target: message.target, body, mode, expected_turn: undefined }, { id, revision: message.binding_revision ?? 0 }, author),
        );
        return { binding, mode, before };
      });
      if (known.before) return known.before;
      const { binding, mode } = known;
      if (binding.status !== "active") return fail("binding_inactive", `The binding is ${binding.status}.`, { binding_id: id });
      if (!binding.direction.inbound) return fail("unsupported", "This chat may not write to the session.", { binding_id: id });
      if (mode === "steer" || (mode === "auto" && binding.inbound_mode === "follow_up"))
        return fail("invalid_arguments", `Through this binding a message may be delivered at most as ${binding.inbound_mode}.`, { binding_id: id, mode, inbound_mode: binding.inbound_mode });
      return ports.send({
        sender: {
          principal,
          ...(author ? { bucket: `${principal}#author:${author.platform_user_id}` } : {}),
          node: principal,
          actor: binding.account_id,
          origin: { platform: binding.platform, account: binding.account_id, chat: binding.chat_id, thread: binding.thread_id, message: event, ...(author ? { author } : {}) },
          binding: { id, revision: binding.revision },
        },
        target: binding.session_durable_id,
        body,
        mode,
        key,
      });
    },
    binding: (id: string) => store.read((tx) => get(tx, id)),
    /** Number of the newest completion this session has promised, or null. */
    armed: (session: string) => store.read((tx) => number(tx.one("SELECT max(seq) AS seq FROM arms WHERE session = ?", session)?.seq)),
    /** Writes the promised completions up to that number: later ones belong to a later run. */
    complete: (session: string, outcome: RunOutcome, through: number) =>
      store.write((tx) => {
        expire(tx, now());
        const last = new Map<string, Row>();
        for (const arm of tx.all("SELECT * FROM arms WHERE session = ? AND seq <= ? ORDER BY seq", session, through)) last.set(String(arm.binding), arm);
        tx.run("DELETE FROM arms WHERE session = ? AND seq <= ?", session, through);
        const cursors: number[] = [];
        for (const [id, arm] of last) {
          const row = tx.one("SELECT * FROM bindings WHERE id = ? AND status = 'active' AND revision = ? AND session = ?", id, arm.revision!, session);
          if (row) cursors.push(put(tx, toBinding(tx, row), "completion", String(arm.body), { outcome }));
        }
        return cursors;
      }),
  };
}
export type Relay = ReturnType<typeof createRelay>;
