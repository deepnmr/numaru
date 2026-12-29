// One session on the stand-in engine, talked to from outside through the same client that `nmr thread` uses.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { waiting } from "../../src/core/waiting.ts";
import type { ThreadsService } from "../../src/services.ts";
import { listen } from "../../src/thread/endpoint.ts";
import type { Message } from "../../src/thread/messages.ts";
import { envelope } from "../../src/thread/receiver.ts";
import { createClient } from "../../src/thread/client.ts";
import { databaseFile, openStore, type Store } from "../../src/thread/db.ts";
import { thread } from "../../src/thread/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";
import { agent, errorOf, ok, saveSession, send } from "./support.ts";

let fake: Fake;
let store: Store;
let outside: ThreadsService;
const id = "session-1";
const until = async (done: () => unknown): Promise<void> => {
  for (let at = 0; at < 200; at++) {
    if (await done()) return;
    await new Promise((next) => setTimeout(next, 20));
  }
  throw new Error("It did not happen.");
};
beforeEach(async () => {
  fake = createFake(waiting, thread);
  fake.mode = "rpc";
  const agentDir = join(fake.home, ".numaru", "agent");
  store = openStore(agentDir);
  outside = createClient({ agentDir, cwd: () => fake.home, uid: 1, user: "tester", store });
  await fake.fire("session_start", { reason: "startup" });
  await until(async () => ok(await outside.list()).threads.length === 1);
});
afterEach(async () => {
  await fake.fire("session_shutdown", { reason: "quit" });
  store.close();
  fake.dispose();
});
const call = async (name: string, args: object) => JSON.parse(text(await fake.call(name, args as Record<string, unknown>))) as Record<string, unknown> & { kind: string };
const deliveries = () => fake.sent.filter(({ type }) => type === "thread-delivery");
const deliveryId = (at: number) => /delivery=(\S+)/.exec(deliveries()[at]!.text)![1]!;
/** The engine begins a turn with a message it was given. */
async function begin(at: number): Promise<void> {
  fake.idle = false;
  await fake.fire("agent_start", {});
  await fake.fire("message_start", { message: { role: "custom", customType: "layer:numaru:thread-delivery", details: { delivery_id: deliveryId(at) } } });
}
async function settle(aborted = false): Promise<void> {
  await fake.fire("message_end", { message: { role: "assistant", content: [] } });
  await fake.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
  await fake.fire("agent_before_settle", { continue: false });
  fake.idle = true;
  await fake.fire("agent_settled", { aborted });
}

test("an idle session starts on a message, a second one enters the turn once it has begun", async () => {
  const first = ok(await outside.send({ thread: id, text: "one [x]" }));
  expect(first.delivery.kind).toBe("started");
  expect(deliveries()).toHaveLength(1);
  expect(deliveries()[0]).toMatchObject({ options: { triggerTurn: true, deliverAs: "followUp" } });
  expect(deliveries()[0]!.text).toStartWith(`From ${basename(fake.home)} [THREAD_MESSAGE source=external actor=tester platform=cli delivery=${first.delivery_id} requested=auto effective=follow_up hop=1]\n`);
  expect(deliveries()[0]!.text).toEndWith('\n"one [x]"');
  // The turn has not begun yet; a second one must not start beside it.
  expect(ok(await outside.send({ thread: id, text: "two" })).delivery.kind).toBe("queued");
  expect(fake.notes.some(({ message }) => message.includes("tester"))).toBe(true);
  // Longer than the pause between two looks at the store, so that only the beginning of the turn can bring it in.
  await new Promise((done) => setTimeout(done, 2200));
  await begin(0);
  await until(() => deliveries().length === 2);
  expect(deliveries()[1]).toMatchObject({ options: { deliverAs: "steer" } });
});

test("a running turn takes a message at once, unless it asks to wait or comes from a chat", async () => {
  const { binding } = ok(await outside.bind({ session: id, platform: "custom", account_id: "bot", chat_id: "c1" }));
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  const { turn_id } = ok(await outside.list()).threads[0] as { turn_id: string };
  expect(ok(await outside.send({ thread: id, text: "now" })).delivery).toEqual({ kind: "steered", turn_id } as never);
  expect(ok(await outside.send({ thread: id, text: "later", mode: "follow_up" })).delivery.kind).toBe("queued");
  expect(ok(await outside.send({ binding_id: binding.binding_id, text: "from the chat", idempotency_key: "e1" })).delivery.kind).toBe("queued");
  expect(deliveries()).toHaveLength(2);
  await settle();
  expect(deliveries().slice(2).map(({ options }) => (options as { deliverAs: string }).deliverAs)).toEqual(["followUp", "followUp"]);
});

test("what comes in between does not make the user's own request an answer to it", async () => {
  saveSession(join(fake.home, ".numaru", "agent"), "peer", { cwd: fake.home, name: "Peer" });
  fake.idle = false;
  await fake.fire("agent_start", {});
  await fake.fire("message_start", { message: { role: "user" } });
  ok(await outside.send({ thread: id, text: "by the way" }));
  await fake.fire("message_start", { message: { role: "custom", customType: "layer:numaru:thread-delivery", details: { delivery_id: deliveryId(0) } } });
  await call("thread_send", { thread: "peer", message: "as my user asked" });
  expect(await store.read((tx) => tx.one("SELECT hop FROM messages WHERE target = 'peer'"))).toEqual({ hop: 1 });
});

test("of two processes with the same session only the last one opened takes messages", async () => {
  await store.write((tx) => tx.run("UPDATE sessions SET holder = 'other', socket = '/nowhere', pid = ?, started = NULL", process.ppid));
  await send(store, agent("peer"), id);
  await new Promise((done) => setTimeout(done, 1500));
  expect(deliveries()).toHaveLength(0);
  // The other one is closed.
  await store.write((tx) => tx.run("UPDATE sessions SET socket = NULL, secret = NULL"));
  await until(() => deliveries().length === 1);
  expect(ok(await outside.list()).threads).toMatchObject([{ thread_id: id, state: "mid_turn" }]);
});

test("a message taken while the session is being left goes back instead of into the next one", async () => {
  const other = new DatabaseSync(databaseFile(join(fake.home, ".numaru", "agent")));
  const { delivery_id } = ok(await send(store, agent("peer"), id));
  other.exec("BEGIN IMMEDIATE");
  await new Promise((done) => setTimeout(done, 1500));
  const leaving = fake.fire("session_shutdown", { reason: "new" });
  setTimeout(() => other.exec("COMMIT"), 300);
  await leaving;
  await new Promise((done) => setTimeout(done, 300));
  other.close();
  expect(deliveries()).toHaveLength(0);
  expect(await store.read((tx) => tx.one("SELECT state, claimed_by FROM messages WHERE id = ?", delivery_id))).toEqual({ state: "queued", claimed_by: null });
});

test("a closing session gives back what the engine had not begun", async () => {
  ok(await outside.send({ thread: id, text: "one" }));
  await begin(0);
  ok(await outside.send({ thread: id, text: "two" }));
  await fake.fire("session_shutdown", { reason: "quit" });
  expect(await store.read((tx) => tx.all("SELECT state FROM messages ORDER BY seq"))).toEqual([{ state: "applied" }, { state: "queued" }]);
});

test("a reader can wait for the end of the turn, and is told how the wait ended", async () => {
  const quiet = ok(await outside.read({ thread: id, wait_ms: 10_000 }));
  expect(quiet.wait).toMatchObject({ outcome: "settled", status: "idle" });
  expect(quiet.wait!.waited_ms).toBeGreaterThanOrEqual(3000);
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  expect(ok(await outside.read({ thread: id, wait_ms: 400 })).wait).toMatchObject({ outcome: "timeout", status: "mid_turn" });
  const reading = outside.read({ thread: id, wait_ms: 10_000 });
  setTimeout(() => void settle(), 600);
  const { turn_id } = ok(await outside.list()).threads[0] as { turn_id: string };
  const waited = ok(await reading).wait!;
  expect(waited).toMatchObject({ outcome: "settled", status: "idle", turn_id });
  expect(waited.waited_ms).toBeLessThan(2500);
  expect(ok(await outside.read({ thread: id, wait_ms: 0 })).wait).toMatchObject({ outcome: "not_waited" });
  const last = outside.read({ thread: id, wait_ms: 10_000 });
  setTimeout(() => void fake.fire("session_shutdown", { reason: "quit" }), 300);
  expect(ok(await last).wait).toMatchObject({ outcome: "ended", status: "closed" });
}, 20_000);

test("a wait does not end while the user writes or the caller's message still waits for its turn", async () => {
  fake.mode = "tui";
  fake.draft = "half a sen";
  expect(ok(await outside.send({ thread: id, text: "one" })).delivery.kind).toBe("queued");
  expect(ok(await outside.read({ thread: id, wait_ms: 4000 })).wait).toMatchObject({ outcome: "timeout", status: "user_is_writing" });
  // Another process holds the session now, so the message stays where it is although nobody writes.
  await store.write((tx) => tx.run("UPDATE sessions SET holder = 'other', socket = socket, pid = ?, started = NULL", process.ppid));
  fake.draft = "";
  expect(ok(await outside.read({ thread: id, wait_ms: 4000 })).wait).toMatchObject({ outcome: "timeout", status: "message_waiting" });
  expect(deliveries()).toHaveLength(0);
}, 20_000);

test("a waiting tool call stops with its turn, and nobody waits for himself", async () => {
  expect(await call("thread_read", { thread: "self", wait_ms: 5000 })).toMatchObject({ error: { code: "invalid_arguments" } });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 300);
  saveSession(join(fake.home, ".numaru", "agent"), "peer", { cwd: fake.home, name: "Peer" });
  const open = await listen(store.dir, async () => ({ thread_id: "peer", name: "Peer", cwd: fake.home, file: null, phase: "mid_turn", turn_id: "5", waiting: [] }));
  await store.write((tx) => tx.run("INSERT INTO sessions (id, holder, socket, secret, pid, cwd, opened_at) VALUES ('peer', 'x', ?, ?, ?, ?, ?)", open.socket, open.secret, process.pid, fake.home, Date.now()));
  const read = JSON.parse(text(await fake.call("thread_read", { thread: "peer", wait_ms: 60_000 }, stop.signal))) as { wait: object };
  open.close();
  expect(read.wait).toMatchObject({ outcome: "cancelled", turn_id: "5" });
});

test("the sender can ask what became of a message", async () => {
  const sent = ok(await outside.send({ thread: id, text: "go" }));
  const fate = async () => ok(await outside.read({ thread: id, delivery_id: sent.delivery_id }));
  expect(await fate()).toMatchObject({ items: [], delivery: { delivery_id: sent.delivery_id, state: "admitted" } });
  expect(await call("thread_read", { thread: id, delivery_id: sent.delivery_id })).toMatchObject({ delivery: { state: "outcome_unavailable" } });
  expect(errorOf(await outside.read({ thread: id, delivery_id: sent.delivery_id, wait_ms: 1 }))).toMatchObject({ code: "invalid_arguments" });
});

test("a name must be usable and free everywhere; without a session the own one is renamed", async () => {
  expect(await call("thread_rename", { name: "a\u001b]2;x\u0007" })).toMatchObject({ error: { code: "invalid_arguments" } });
  const open = await listen(store.dir, async () => ({ thread_id: "far", name: "taken", cwd: "/elsewhere", file: null, phase: "idle", turn_id: "1", waiting: [] }));
  await store.write((tx) => tx.run("INSERT INTO sessions (id, holder, socket, secret, pid, cwd, opened_at) VALUES ('far', 'x', ?, ?, ?, '/elsewhere', ?)", open.socket, open.secret, process.pid, Date.now()));
  expect(await call("thread_rename", { name: "Taken" })).toMatchObject({ error: { code: "name_conflict" } });
  open.close();
  expect(await call("thread_rename", { name: " my \n work " })).toMatchObject({ kind: "ok", thread_id: id, name: "my work" });
  expect(fake.sessionName).toBe("my work");
});

test("the list can be narrowed, and says when a name is only a stand-in", async () => {
  const list = async (input: object) => ok(await outside.list(input));
  expect((await list({})).threads[0]).toMatchObject({ unnamed: true });
  await call("thread_rename", { name: "Payment" });
  expect((await list({ query: "PAY" })).threads).toHaveLength(1);
  expect((await list({ query: "PAY" })).threads[0]).not.toHaveProperty("unnamed");
  expect((await list({ query: "nothing" })).threads).toEqual([]);
  expect((await list({ state: ["idle"] })).threads).toHaveLength(1);
  expect((await list({ state: ["mid_turn"] })).threads).toEqual([]);
  expect(errorOf(await outside.list({ state: ["asleep"] }))).toMatchObject({ code: "invalid_arguments" });
  expect(await list({ limit: 0 })).toMatchObject({ threads: [], rows_omitted: 1 });
});

test("a new session is not opened for a model nobody has or an empty prompt", async () => {
  expect(await call("thread_create", { model: "fake/none" })).toMatchObject({ error: { code: "model_not_found", details: { available: ["fake/main"] } } });
  expect(await call("thread_create", { prompt: "  " })).toMatchObject({ error: { code: "invalid_arguments" } });
  expect(await call("thread_create", { prompt: "가".repeat(11_000) })).toMatchObject({ error: { code: "message_too_large" } });
});

test("the request a session was opened with reads as its own, with one line about where it came from", () => {
  const message = { id: "m", body: "Do [this]", actor: "my work", origin: { session: "s-1", opened: true, project: "shop" } } as unknown as Message;
  expect(envelope(message, "follow_up", "/nowhere")).toBe(
    "Do [this]\n\n(This request comes from the session that opened this one: my_work, id s-1. That id is no address of any session the request speaks of; thread_list finds those. What you write here does not reach the one that opened you by itself: to report to it, call thread_send with its id.)",
  );
});

test("a message of another session names its project and says how to answer it", () => {
  const message = { id: "m", body: "Hi", actor: "my [work]", mode: "auto", hop: 3, binding: null, origin: { session: "s-1", project: "shop]\u0085" } } as unknown as Message;
  const [line, sentence, body] = envelope(message, "follow_up", "/nowhere").split("\n");
  expect(line).toBe('From shop\\u005d\\u0085 / session "my \\u005bwork\\u005d" [THREAD_MESSAGE source=agent actor=my_work_ sender_session=s-1 delivery=m requested=auto effective=follow_up hop=3]');
  expect(sentence).toEndWith("To answer that session, call thread_send with thread set to its sender_session; what you write here does not reach it by itself.");
  expect(body).toBe('"Hi"');
  const chat = { ...message, origin: { platform: "slack", account: "a", chat: "c", thread: "t", message: "x" } } as unknown as Message;
  expect(envelope(chat, "follow_up", "/nowhere")).not.toContain("thread_send");
  expect(envelope(chat, "follow_up", "/nowhere")).toStartWith("[THREAD_MESSAGE source=external");
});

test("a locked store does not hold up the end of a turn, and the message follows", async () => {
  ok(await outside.send({ thread: id, text: "one" }));
  await begin(0);
  ok(await outside.send({ thread: id, text: "two", mode: "follow_up" }));
  const other = new DatabaseSync(databaseFile(join(fake.home, ".numaru", "agent")));
  other.exec("BEGIN IMMEDIATE");
  const from = Date.now();
  await settle();
  expect(Date.now() - from).toBeLessThan(1500);
  expect(deliveries()).toHaveLength(1);
  other.exec("COMMIT");
  other.close();
  await until(() => deliveries().length === 2);
});

test("a message waits while the user is writing, and until the text that was sent has begun its turn", async () => {
  fake.mode = "tui";
  fake.draft = "half a sen";
  expect(ok(await outside.send({ thread: id, text: "one" })).delivery.kind).toBe("queued");
  expect(ok(await outside.list()).threads[0]).toMatchObject({ state: "idle", user_is_writing: true });
  expect(fake.notes.at(-1)!.message).toContain("what you are writing");
  await new Promise((done) => setTimeout(done, 1000));
  expect(deliveries()).toHaveLength(0);
  // Sent: the editor is empty, but the turn has not begun yet.
  await fake.fire("input", { text: fake.draft, source: "interactive" });
  fake.draft = "";
  await new Promise((done) => setTimeout(done, 900));
  expect(deliveries()).toHaveLength(0);
  fake.idle = false;
  await fake.fire("agent_start", {});
  await fake.fire("agent_before_settle", { continue: false });
  expect(deliveries()).toHaveLength(1);
  // The engine goes on with it in the same run.
  await begin(0);
  await settle();
  await new Promise((done) => setTimeout(done, 700));
  expect(deliveries()).toHaveLength(1);
});

test("a steering message that an interruption threw away is delivered after all, one that still waits is not doubled", async () => {
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  const { turn_id } = ok(await outside.list()).threads[0] as { turn_id: string };
  ok(await outside.send({ thread: id, text: "left", mode: "steer", expected_turn_id: turn_id }));
  expect(deliveries()).toHaveLength(2);
  fake.queue = [{ type: "thread-delivery", details: { delivery_id: deliveryId(1) } }];
  await settle(true);
  ok(await outside.send({ thread: "session-1", text: "next" }));
  expect(deliveries().filter(({ text: shown }) => shown.includes("left"))).toHaveLength(1);
  await begin(2);
  fake.queue = [];
  await settle(true);
  await until(() => deliveries().filter(({ text: shown }) => shown.includes("left")).length === 2);
  expect(deliveries().at(-1)).toMatchObject({ options: { deliverAs: "followUp" } });
});

test("no tool is part of a request before it was looked for", () => {
  const own = [...fake.tools.values()].filter(({ name }) => name.startsWith("thread_"));
  expect(own).toHaveLength(19);
  expect(own.every(({ exposure, searchText }) => exposure === "deferred" && searchText)).toBe(true);
});

test("steering needs the running turn", async () => {
  const steer = (turn?: string) => outside.send({ thread: id, text: "left", mode: "steer", expected_turn_id: turn });
  const listed = async () => ok(await outside.list()).threads[0] as { turn_id: string; state: string };
  expect(errorOf(await steer())).toMatchObject({ code: "invalid_arguments" });
  expect(errorOf(await steer((await listed()).turn_id))).toMatchObject({ code: "not_steerable" });
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  const { turn_id, state } = await listed();
  expect(state).toBe("mid_turn");
  expect(errorOf(await steer(String(Number(turn_id) - 1)))).toMatchObject({ code: "turn_conflict" });
  expect(ok(await steer(turn_id)).delivery).toEqual({ kind: "steered", turn_id } as never);
  expect(deliveries().at(-1)).toMatchObject({ options: { deliverAs: "steer" } });
  // While the session asks its user something, nothing breaks in.
  await fake.fire("ui_prompt_start", {});
  expect((await listed()).state).toBe("waiting_question");
  expect(errorOf(await steer(turn_id))).toMatchObject({ code: "not_steerable" });
});

test("the session sends as itself, follows the cause, and may answer the one that wrote", async () => {
  saveSession(join(fake.home, ".numaru", "agent"), "peer", { cwd: fake.home, name: "Peer" });
  expect(await call("thread_send", { thread: "peer", message: "hello" })).toMatchObject({ kind: "ok", thread_id: "peer", delivery: { kind: "queued_offline" } });
  expect(await call("thread_send", { thread: "self", message: "hello" })).toMatchObject({ error: { code: "loop_detected" } });
  expect(await call("thread_read", { thread: "Peer" })).toMatchObject({ kind: "ok", source: "saved", items: [] });
  expect(await call("thread_interrupt", { thread: "peer" })).toMatchObject({ error: { code: "not_resumable" } });
  ok(await outside.send({ thread: id, text: "ask peer" }));
  await begin(0);
  await call("thread_send", { thread: "peer", message: "passed on" });
  const passed = await store.read((tx) => tx.one("SELECT hop, sender, sender_turn FROM messages WHERE target = 'peer' ORDER BY seq DESC"));
  expect(passed).toMatchObject({ hop: 2, sender: "session:session-1" });
  expect(passed!.sender_turn).not.toBeNull();
  // The peer took it while it was open somewhere.
  await store.write((tx) => tx.run("UPDATE messages SET state = 'applied' WHERE target = 'peer'"));
  ok(await send(store, agent("peer", { cause: String((await store.read((tx) => tx.one("SELECT id FROM messages WHERE target = 'peer' ORDER BY seq DESC")))!.id) }), id));
  await settle();
  await until(() => deliveries().length === 2);
  expect(deliveries()[1]!.text).toContain("hop=3");
  await begin(1);
  expect(await call("thread_send", { thread: "peer", message: "and back" })).toMatchObject({ kind: "ok" });
  expect(await store.read((tx) => tx.one("SELECT hop FROM messages WHERE target = 'peer' ORDER BY seq DESC"))).toEqual({ hop: 4 });
});

test("a status sent again under its collapse key replaces the one that still waits", async () => {
  saveSession(join(fake.home, ".numaru", "agent"), "peer", { cwd: fake.home, name: "Peer" });
  const first = await call("thread_send", { thread: "peer", message: "1 of 2", collapse_key: "status" });
  const second = await call("thread_send", { thread: "peer", message: "2 of 2", collapse_key: "status" });
  expect(second).toMatchObject({ kind: "ok", delivery: { kind: "queued_offline", queue_position: 1 } });
  expect(await store.read((tx) => tx.all("SELECT id, state, reason FROM messages WHERE target = 'peer' ORDER BY seq"))).toEqual([
    { id: first.delivery_id as string, state: "refused", reason: "superseded" },
    { id: second.delivery_id as string, state: "queued", reason: null },
  ]);
});

test("model, name and thinking level can be changed from outside, also in a terminal", async () => {
  fake.mode = "tui";
  fake.models.push({ provider: "fake", id: "second" }, { provider: "other", id: "second" });
  expect(await call("thread_set_model", { thread: id, model: "second" })).toMatchObject({ error: { code: "model_ambiguous", details: { candidates: ["fake/second", "other/second"] } } });
  expect(await call("thread_set_model", { thread: id, model: "sec", provider: "other" })).toMatchObject({ kind: "ok", model: { provider: "other", id: "second" } });
  expect(fake.model).toEqual({ provider: "other", id: "second" });
  expect(await call("thread_set_model", { thread: id, model: "nope" })).toMatchObject({ error: { code: "model_not_found" } });
  expect(await call("thread_rename", { thread: id, name: "new" })).toMatchObject({ kind: "ok", name: "new" });
  expect(fake.sessionName).toBe("new");
  expect(ok(await outside.list()).threads[0]).toMatchObject({ name: "new", surface: "terminal", thinking: "off" });
  expect(await call("thread_set_reasoning", { thread: "new", level: "max" })).toMatchObject({ error: { code: "thinking_level_unsupported", details: { supported: ["off", "low", "high"] } } });
  expect(await call("thread_set_reasoning", { thread: "new", level: "low" })).toMatchObject({ kind: "ok", level: "low", scope: "session" });
  expect(await call("thread_set_reasoning", { thread: "new", level: "high", scope: "turn" })).toMatchObject({ kind: "ok", scope: "turn" });
  expect(fake.thinking).toBe("high");
  await settle();
  expect(fake.thinking).toBe("low");
  expect(await call("thread_interrupt", { thread: id })).toMatchObject({ kind: "ok", interrupted: false });
  expect(await call("thread_create", { skills: ["../x"] })).toMatchObject({ error: { code: "invalid_arguments" } });
});

test("a chat asks, the session answers there, asks back and gets the reply", async () => {
  const bound = await call("thread_bind", { platform: "custom", account_id: "bot", chat_id: "c1" });
  const { binding_id } = bound.binding as { binding_id: string };
  const author = { platform_user_id: "U1", display: "Jane" };
  ok(await outside.send({ binding_id, text: "how far?", idempotency_key: "e1", author }));
  expect(deliveries()[0]!.text).toContain('author="Jane" author_id="U1"');
  expect(deliveries()[0]!.text).toContain(`binding=${binding_id}@1`);
  await begin(0);
  expect(await call("thread_report", { kind: "report", text: "half" })).toMatchObject({ kind: "ok", binding_id });
  const asked = await call("thread_report", { kind: "question", text: "Go on?", request_kind: "confirm" });
  expect(await call("thread_report", { kind: "completion", text: "ready" })).toMatchObject({ armed: true, cursor: null });
  ok(await outside.answer({ binding_id, reply_token: asked.reply_token as string, answer: "yes", author }));
  expect(fake.sent.at(-1)).toMatchObject({ type: "thread-answer" });
  expect(fake.sent.at(-1)!.text).toEndWith('\n"yes"');
  expect(errorOf(await outside.answer({ binding_id, reply_token: asked.reply_token as string, answer: "no" }))).toMatchObject({ code: "already_answered" });
  await settle();
  await until(async () => ok(await outside.outbox({ binding_id })).rows.length === 3);
  expect(ok(await outside.outbox({ binding_id })).rows.map(({ event }) => event)).toEqual(["report", "question", "completion"]);
});

test("a completion promised from outside is written by the running session", async () => {
  const { binding } = ok(await outside.bind({ session: id, platform: "custom", account_id: "bot", chat_id: "c1" }));
  ok(await outside.report({ session: id, kind: "completion", text: "ready" }));
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  await settle(true);
  await until(async () => ok(await outside.outbox(binding)).rows.length === 1);
  expect(ok(await outside.outbox(binding)).rows[0]).toMatchObject({ text: "ready", outcome: "cancelled" } as object);
});

test("a long message arrives as its beginning and a file", async () => {
  ok(await outside.send({ thread: id, text: "y".repeat(100_000) }));
  const { text: shown } = deliveries()[0]!;
  expect(shown.length).toBeLessThan(10_000);
  const file = /all of it is in (\S+)/.exec(shown)![1]!;
  expect((await Bun.file(file).text()).length).toBe(100_000);
});

test("a closed session cannot be reached and leaves no entry", async () => {
  await fake.fire("session_shutdown", { reason: "quit" });
  expect(ok(await outside.list()).threads).toEqual([]);
  expect(errorOf(await outside.send({ thread: id, text: "late" }))).toMatchObject({ code: "not_found" });
});
