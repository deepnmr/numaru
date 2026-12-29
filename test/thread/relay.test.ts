import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { withCallSignal } from "../../src/core/call-signal.ts";
import { databaseFile } from "../../src/thread/db.ts";
import { answer } from "../../src/thread/errors.ts";
import { enqueue, settleSend, type SendRequest } from "../../src/thread/messages.ts";
import { createRelay, type BindInput, type HandOver, type Relay } from "../../src/thread/relay.ts";
import { errorOf, ok, world } from "./support.ts";

let w: ReturnType<typeof world>;
let relay: Relay;
let handed: { session: string; text: string }[];
let hand: () => Promise<HandOver>;
const sent: SendRequest[] = [];
beforeEach(() => {
  w = world();
  handed = [];
  sent.length = 0;
  hand = async () => ({ taken: true });
  relay = createRelay(w.store, {
    hand: async (session, { text }) => {
      handed.push({ session, text });
      return hand();
    },
    async send(request) {
      sent.push(request);
      const written = await enqueue(w.store, request);
      return "settled" in written ? written.settled : settleSend(w.store, request, written.fresh, true);
    },
  });
});
afterEach(() => w.end());
const chat = (chat_id: string, more: Partial<BindInput> = {}): BindInput => ({ platform: "custom", account_id: "bot", chat_id, ...more });
const bind = async (session: string, chat_id: string, more: Partial<BindInput> = {}) => ok(await relay.bind("p", session, chat(chat_id, more))).binding;
const report = (session: string, event: "milestone" | "report" | "question" | "completion", text: string, more: object = {}) => relay.report("p", { session, event, text, ...more });
const code = async (work: () => Promise<unknown>) => errorOf(await answer(work));

test("a chat has one binding, and changes need its revision", async () => {
  const first = await bind("s1", "c1");
  expect(first).toMatchObject({ revision: 1, status: "active", thread_id: "@chat", inbound_mode: "auto", ttl_seconds: 604800, outbound_events: ["milestone", "report", "question", "completion"] });
  expect(await code(() => relay.bind("p", "s2", chat("c1")))).toMatchObject({ code: "binding_conflict", binding_id: first.binding_id, revision: 1, session: "s1" });
  expect(await code(() => relay.rebind("p", first.binding_id, 7, "s2"))).toMatchObject({ code: "stale_revision", revision: 1 });
  await relay.inbound(first.binding_id, "e1", "waits for s1");
  const moved = ok(await relay.rebind("p", first.binding_id, 1, "s2"));
  expect(moved.binding).toMatchObject({ revision: 2, session_durable_id: "s2", expires_at: first.expires_at });
  expect(moved.closed).toHaveLength(1);
  expect(ok(await relay.unbind("p", first.binding_id, 2))).toMatchObject({ already_closed: false, binding: { status: "detached", revision: 3 } });
  expect(ok(await relay.unbind("p", first.binding_id, 2))).toMatchObject({ already_closed: true });
  expect(await code(() => relay.rebind("p", first.binding_id, 3, "s1"))).toMatchObject({ code: "binding_inactive" });
  await bind("s2", "c1");
});

test("bindings end by themselves unless they were made to last", async () => {
  const short = await bind("s1", "c1", { ttl_seconds: 60 });
  const lasting = await bind("s1", "c2", { ttl_seconds: null });
  w.tick(60_000);
  const listed = await relay.bindings({ session: "s1" });
  expect(listed.bindings.map(({ binding_id, status }) => [binding_id, status])).toEqual([[short.binding_id, "expired"], [lasting.binding_id, "active"]]);
  expect(await code(async () => relay.bind("p", "s", chat("c", { ttl_seconds: 0 })))).toMatchObject({ code: "invalid_arguments" });
  expect(await code(async () => relay.bind("p", "s", chat("c", { platform: "fax" })))).toMatchObject({ code: "invalid_arguments" });
  expect(await code(async () => relay.bind("p", "s", chat("c\nd")))).toMatchObject({ code: "invalid_arguments" });
});

test("pages of bindings do not shift when one is added", async () => {
  for (const id of ["1", "2", "3"]) await bind("s", id);
  const first = await relay.bindings({}, undefined, 2);
  await bind("s", "4");
  const second = await relay.bindings({}, first.next_cursor!, 2);
  expect([...first.bindings, ...second.bindings].map(({ chat_id }) => chat_id)).toEqual(["1", "2", "3"]);
  expect(second.next_cursor).toBeNull();
  expect(await code(async () => relay.bindings({}, "nonsense"))).toMatchObject({ code: "cursor_invalid" });
});

test("reports wait in order until they are acknowledged, and milestones edit one message", async () => {
  const { binding_id: id } = await bind("s", "c");
  const other = await bind("s2", "c2");
  const one = ok(await report("s", "milestone", "half")).cursor!;
  const foreign = ok(await report("s2", "report", "not yours")).cursor!;
  const two = ok(await report("s", "milestone", "nearly")).cursor!;
  expect(existsSync(join(w.store.dir, "outbox.marker"))).toBe(true);
  expect((await relay.outbox(id)).rows.map(({ cursor, text }) => [cursor, text])).toEqual([[one, "half"], [two, "nearly"]]);
  expect(await code(() => relay.ack(id, foreign))).toMatchObject({ code: "cursor_invalid" });
  expect(await relay.ack(id, one, "m1")).toMatchObject({ acked_cursor: one, changed: true });
  expect(await relay.ack(id, one)).toMatchObject({ changed: false });
  expect((await relay.outbox(id)).rows).toMatchObject([{ cursor: two, edit_message_id: "m1" }]);
  expect((await relay.outbox(id, 0)).rows).toHaveLength(2);
  expect((await relay.outbox(other.binding_id)).rows).toHaveLength(1);
});

test("a report goes to the chat that is being answered and never to a guess", async () => {
  expect(await code(() => report("s", "report", "x"))).toMatchObject({ code: "invalid_arguments" });
  const a = await bind("s", "a");
  expect(ok(await report("s", "report", "x")).binding_id).toBe(a.binding_id);
  const b = await bind("s", "b", { outbound_events: ["report"] });
  expect(await code(() => report("s", "report", "x"))).toMatchObject({ code: "invalid_arguments", binding_ids: [a.binding_id, b.binding_id] });
  const fromA = ok(await relay.inbound(a.binding_id, "1", "hi")).delivery_id;
  const fromB = ok(await relay.inbound(b.binding_id, "1", "hi")).delivery_id;
  expect(ok(await report("s", "report", "x", { origins: [fromB] })).binding_id).toBe(b.binding_id);
  expect(await code(() => report("s", "report", "x", { origins: [fromA, fromB] }))).toMatchObject({ code: "invalid_arguments" });
  expect(await code(() => report("s", "report", "x", { origins: [fromA], typed: true }))).toMatchObject({ code: "invalid_arguments" });
  expect(await code(() => report("s", "milestone", "x", { origins: [fromB] }))).toMatchObject({ code: "unsupported" });
  expect(await code(() => report("other", "report", "x", { binding_id: a.binding_id }))).toMatchObject({ code: "scope_denied" });
});

test("an event of the chat reaches the session once, within what the binding allows", async () => {
  const { binding_id: id } = await bind("s", "c", { inbound_mode: "follow_up" });
  const author = { platform_user_id: "U1", display: "Jane [Doe]" };
  const first = ok(await relay.inbound(id, "e1", "hi", { author }));
  expect(ok(await relay.inbound(id, "e1", "hi", { author }))).toMatchObject({ delivery_id: first.delivery_id, deduplicated: true });
  expect(await code(() => relay.inbound(id, "e1", "other", { author }))).toMatchObject({ code: "idempotency_conflict" });
  expect(await code(() => relay.inbound(id, "e2", "hi", { mode: "auto" }))).toMatchObject({ code: "invalid_arguments", inbound_mode: "follow_up" });
  expect(await code(() => relay.inbound(id, "e3", "hi", { author: { platform_user_id: "U1", display: "two\nlines" } }))).toMatchObject({ code: "invalid_arguments" });
  // Every person has a budget of their own.
  for (let at = 0; at < 7; at++) ok(await relay.inbound(id, `m${at}`, "hi", { author }));
  expect(await code(() => relay.inbound(id, "m8", "hi", { author }))).toMatchObject({ code: "overloaded" });
  ok(await relay.inbound(id, "m9", "hi", { author: { platform_user_id: "U2", display: "Bo" } }));
  // The program that lost our answer asks again after the binding was closed.
  ok(await relay.unbind("p", id, 1));
  expect(ok(await relay.inbound(id, "e1", "hi", { author })).delivery_id).toBe(first.delivery_id);
  expect(await code(() => relay.inbound(id, "new", "hi"))).toMatchObject({ code: "binding_inactive" });
});

test("a question takes one answer, through the binding that asked", async () => {
  const { binding_id: id } = await bind("s", "c");
  const other = await bind("s", "d");
  const ask = async (more: object = {}) => ok(await report("s", "question", "Go?", { request_id: "r", binding_id: id, ...more })).reply_token!;
  const token = await ask({ request_kind: "confirm" });
  expect(await code(() => relay.answer(other.binding_id, token, "yes"))).toMatchObject({ code: "binding_mismatch" });
  expect(await code(() => relay.answer(id, `${token}x`, "yes"))).toMatchObject({ code: "invalid_arguments" });
  expect(await code(() => relay.answer(id, token, "maybe"))).toMatchObject({ code: "invalid_arguments", request_kind: "confirm" });
  expect(handed).toEqual([]);

  hand = () => Promise.reject(new Error("closed"));
  expect(await code(() => relay.answer(id, token, "yes"))).toMatchObject({ code: "host_unavailable" });
  expect((await relay.outbox(id)).rows[0]).toMatchObject({ question_state: "pending", answer_state: null });
  hand = async () => ({ taken: true });
  const author = { platform_user_id: "U1", display: "Jane" };
  expect(ok(await relay.answer(id, token, "yes", author)).answered_by).toEqual(author);
  expect((await relay.outbox(id)).rows[0]).toMatchObject({ question_state: "answered", answer_state: "delivered", answered_by: author });
  expect(await code(() => relay.answer(id, token, "no"))).toMatchObject({ code: "already_answered" });
  expect(handed).toHaveLength(2);

  const closed = await ask();
  await relay.closeQuestion("s", "r");
  expect(await code(() => relay.answer(id, closed, "yes"))).toMatchObject({ code: "already_answered" });
  const gone = await ask({ request_id: "r2" });
  hand = async () => ({ taken: false, reason: "closed" });
  expect(await code(() => relay.answer(id, gone, "yes"))).toMatchObject({ code: "stale_token" });
  // The session was opened again since it asked.
  await w.store.write((tx) => tx.run("INSERT INTO sessions (id, holder) VALUES ('s', 'later') ON CONFLICT DO UPDATE SET holder = 'later'"));
  expect(await code(() => relay.answer(id, gone, "yes"))).toMatchObject({ code: "stale_token" });
});

test("an answer whose carrier died is taken over after two minutes", async () => {
  const { binding_id: id } = await bind("s", "c");
  const token = ok(await report("s", "question", "Go?", { request_id: "r" })).reply_token!;
  let release = () => {};
  hand = () => new Promise((_, failed) => (release = () => failed(new Error("gone"))));
  const stuck = relay.answer(id, token, "first");
  while (handed.length === 0) await new Promise((done) => setTimeout(done, 5));
  expect(await code(() => relay.answer(id, token, "second"))).toMatchObject({ code: "answer_in_progress" });
  w.tick(120_000);
  const late = release;
  hand = async () => ({ taken: false, reason: "already_resolved" });
  expect(await code(() => relay.answer(id, token, "second"))).toMatchObject({ code: "already_answered" });
  late();
  expect(errorOf(await stuck)).toMatchObject({ code: "host_unavailable" });
  // The late failure of the first must not open the question again.
  expect((await relay.outbox(id)).rows[0]).toMatchObject({ question_state: "answered", answer_state: "delivered" });
});

test("a completion is written when the work ends, for the run that promised it", async () => {
  const { binding_id: id } = await bind("s", "c");
  expect(ok(await report("s", "completion", "done with one"))).toMatchObject({ armed: true, cursor: null });
  const through = (await relay.armed("s"))!;
  ok(await report("s", "completion", "done with two"));
  expect((await relay.outbox(id)).rows).toEqual([]);
  await relay.complete("s", "failed", through);
  expect((await relay.outbox(id)).rows).toMatchObject([{ event: "completion", text: "done with one", outcome: "failed" }]);
  await relay.complete("s", "completed", (await relay.armed("s"))!);
  expect((await relay.outbox(id)).rows.at(-1)).toMatchObject({ text: "done with two", outcome: "completed" });
  expect(await relay.armed("s")).toBeNull();
  ok(await report("s", "completion", "never"));
  const last = (await relay.armed("s"))!;
  ok(await relay.unbind("p", id, 1));
  await relay.complete("s", "completed", last);
  expect((await relay.outbox(id)).rows).toHaveLength(2);
});

test("a change that has to land keeps waiting for the lock when the call that made it was cancelled", async () => {
  const { binding_id: id } = await bind("s", "c");
  ok(await report("s", "question", "Go?", { request_id: "r" }));
  const other = new DatabaseSync(databaseFile(w.dir));
  other.exec("BEGIN IMMEDIATE");
  setTimeout(() => other.exec("COMMIT"), 200);
  try {
    await withCallSignal(AbortSignal.abort(), () => relay.closeQuestion("s", "r"));
    expect((await relay.outbox(id)).rows.find((row) => row.event === "question")).toMatchObject({ question_state: "answered", answer_state: "delivered" });
  } finally {
    other.close();
  }
});
