// One session on the stand-in engine, talked to from outside through the same client that `nmr thread` uses.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { waiting } from "../../src/core/waiting.ts";
import type { ThreadsService } from "../../src/services.ts";
import { createClient } from "../../src/thread/client.ts";
import { databaseFile, openStore, type Store } from "../../src/thread/db.ts";
import { thread } from "../../src/thread/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";
import { errorOf, ok, saveSession } from "./support.ts";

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

test("an idle session starts on a message, a busy one takes it when its turn ends", async () => {
  const first = ok(await outside.send({ thread: id, text: "one [x]" }));
  expect(first.delivery.kind).toBe("started");
  expect(deliveries()).toHaveLength(1);
  expect(deliveries()[0]).toMatchObject({ options: { triggerTurn: true, deliverAs: "followUp" } });
  expect(deliveries()[0]!.text).toStartWith(`[THREAD_MESSAGE source=external actor=tester platform=cli delivery=${first.delivery_id} requested=auto effective=follow_up hop=1]\n`);
  expect(deliveries()[0]!.text).toEndWith('\n"one [x]"');
  // The turn has not begun yet; a second one must not start beside it.
  expect(ok(await outside.send({ thread: id, text: "two" })).delivery.kind).toBe("queued");
  await begin(0);
  expect(deliveries()).toHaveLength(1);
  expect(fake.notes.some(({ message }) => message.includes("tester"))).toBe(true);
  await settle();
  expect(deliveries()).toHaveLength(2);
});

test("a locked store does not hold up the end of a turn, and the message follows", async () => {
  ok(await outside.send({ thread: id, text: "one" }));
  await begin(0);
  ok(await outside.send({ thread: id, text: "two" }));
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

test("the session sends as itself, follows the cause, and does not reply in a circle", async () => {
  saveSession(join(fake.home, ".numaru", "agent"), "peer", { cwd: fake.home, name: "Peer" });
  expect(await call("thread", { op: "send", thread: "peer", message: "hello" })).toMatchObject({ kind: "ok", thread_id: "peer", delivery: { kind: "queued_offline" } });
  expect(await call("thread", { op: "send", thread: "self", message: "hello" })).toMatchObject({ error: { code: "loop_detected" } });
  expect(await call("thread", { op: "send", thread: "peer" })).toMatchObject({ error: { code: "invalid_arguments" } });
  expect(await call("thread", { op: "read", thread: "Peer" })).toMatchObject({ kind: "ok", source: "saved", items: [] });
  expect(await call("thread", { op: "interrupt", thread: "peer" })).toMatchObject({ error: { code: "not_resumable" } });
  ok(await outside.send({ thread: id, text: "ask peer" }));
  await begin(0);
  await call("thread", { op: "send", thread: "peer", message: "passed on" });
  const passed = await store.read((tx) => tx.one("SELECT hop, sender, sender_turn FROM messages WHERE target = 'peer' ORDER BY seq DESC"));
  expect(passed).toMatchObject({ hop: 2, sender: "session:session-1" });
  expect(passed!.sender_turn).not.toBeNull();
});

test("a terminal says what it does not let others change", async () => {
  fake.models.push({ provider: "fake", id: "second" }, { provider: "other", id: "second" });
  expect(await call("thread", { op: "set_model", thread: id, model: "second" })).toMatchObject({ error: { code: "model_ambiguous", details: { candidates: ["fake/second", "other/second"] } } });
  expect(await call("thread", { op: "set_model", thread: id, model: "sec", provider: "other" })).toMatchObject({ kind: "ok", model: { provider: "other", id: "second" } });
  expect(fake.model).toEqual({ provider: "other", id: "second" });
  expect(await call("thread", { op: "set_model", thread: id, model: "nope" })).toMatchObject({ error: { code: "model_not_found" } });
  expect(await call("thread", { op: "rename", thread: id, name: "new" })).toMatchObject({ error: { code: "unsupported" } });
  expect(await call("thread", { op: "interrupt", thread: id })).toMatchObject({ kind: "ok", interrupted: false });
  expect(await call("thread", { op: "create", skills: ["../x"] })).toMatchObject({ error: { code: "invalid_arguments" } });
});

test("a chat asks, the session answers there, asks back and gets the reply", async () => {
  const bound = await call("thread_relay", { op: "bind", platform: "custom", account_id: "bot", chat_id: "c1" });
  const { binding_id } = bound.binding as { binding_id: string };
  const author = { platform_user_id: "U1", display: "Jane" };
  ok(await outside.send({ binding_id, text: "how far?", idempotency_key: "e1", author }));
  expect(deliveries()[0]!.text).toContain('author="Jane" author_id="U1"');
  expect(deliveries()[0]!.text).toContain(`binding=${binding_id}@1`);
  await begin(0);
  expect(await call("thread_relay", { op: "report", kind: "report", text: "half" })).toMatchObject({ kind: "ok", binding_id });
  const asked = await call("thread_relay", { op: "report", kind: "question", text: "Go on?", request_kind: "confirm" });
  expect(await call("thread_relay", { op: "report", kind: "completion", text: "ready" })).toMatchObject({ armed: true, cursor: null });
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
