// A session without a terminal, with the program that carries it played by the test: what it asks and who may answer.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import type { ThreadsService } from "../../src/services.ts";
import { personConfirms } from "../../src/thread/cli.ts";
import { decidesPermission, permissionTitles } from "../../src/thread/permission.ts";
import { createClient } from "../../src/thread/client.ts";
import { openStore, type Store } from "../../src/thread/db.ts";
import { thread } from "../../src/thread/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";
import { errorOf, ok } from "./support.ts";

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
let handed: Record<string, unknown>[];
let carrying: NodeJS.Timeout | undefined;
function carry(taken = true): void {
  const host = fake.rpc.get("thread.host")!;
  const seen = new Set<unknown>();
  carrying = setInterval(() => {
    for (const { name, data } of fake.emitted) {
      if (name !== "thread_host" || seen.has(data)) continue;
      seen.add(data);
      const { id: request, answer } = data as { id: string; answer: Record<string, unknown> };
      handed.push(answer);
      void host({ reply: { id: request, taken } }, undefined as never);
    }
  }, 5);
}
const ask = (questions: object[]) => fake.rpc.get("thread.host")!({ waiting: questions }, undefined as never);
const shellQuestion = { request_id: "r-shell", kind: "confirm", title: "Allow bash?\nrm -rf build" };
const colourQuestion = { request_id: "r-colour", kind: "select", title: "Which colour?", options: ["Red", "Blue"] };

beforeEach(async () => {
  process.env.NUMARU_THREAD_HOSTED = "1";
  fake = createFake(waiting, thread);
  fake.mode = "rpc";
  handed = [];
  const agentDir = join(fake.home, ".numaru", "agent");
  store = openStore(agentDir);
  outside = createClient({ agentDir, cwd: () => fake.home, uid: 1, user: "tester", store });
  await fake.fire("session_start", { reason: "startup" });
  await until(async () => ok(await outside.list()).threads.length === 1);
  carry();
});
afterEach(async () => {
  clearInterval(carrying);
  await fake.fire("session_shutdown", { reason: "quit" });
  store.close();
  fake.dispose();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("numaru.thread.hosted")];
});
async function question(asked: object): Promise<string> {
  await ask([asked]);
  const { binding } = ok(await outside.bind({ session: id, platform: "custom", account_id: "bot", chat_id: `c-${Math.random()}` }));
  const { request_id, kind } = asked as { request_id: string; kind: string };
  const { reply_token } = ok(await outside.report({ session: id, kind: "question", text: "?", request_id, request_kind: kind }));
  return JSON.stringify({ binding: binding.binding_id, token: reply_token });
}
const viaChat = (ticket: string, answer: string) => {
  const { binding, token } = JSON.parse(ticket) as { binding: string; token: string };
  return outside.answer({ binding_id: binding, reply_token: token, answer });
};

test("a question about permission is listed as one, and a chat may refuse it but not approve it", async () => {
  const ticket = await question(shellQuestion);
  const [row] = ok(await outside.list()).threads as { waiting: object[] }[];
  expect(row!.waiting).toEqual([{ ...shellQuestion, permission: true }]);
  for (const yes of ["yes", "y", "true"]) expect(errorOf(await viaChat(ticket, yes))).toMatchObject({ code: "sender_not_allowed", request_id: "r-shell" });
  await new Promise((done) => setTimeout(done, 50));
  expect(handed).toEqual([]);
  ok(await viaChat(ticket, "no"));
  expect(handed).toEqual([{ request_id: "r-shell", confirmed: false }]);
});

test("ordinary questions are still answered through a chat", async () => {
  const ticket = await question(colourQuestion);
  ok(await viaChat(ticket, "blue"));
  expect(handed).toEqual([{ request_id: "r-colour", value: "Blue" }]);
});

test("a select that decides whether to trust a project takes only a refusal from a chat", async () => {
  const trust = { request_id: "r-trust", kind: "select", title: "Trust this folder?", options: ["Trust", "Do not trust"] };
  const ticket = await question(trust);
  expect(errorOf(await viaChat(ticket, "trust"))).toMatchObject({ code: "sender_not_allowed" });
  expect(errorOf(await viaChat(ticket, "do not trust"))).toMatchObject({ code: "sender_not_allowed" });
  ok(await viaChat(ticket, "no"));
  expect(handed).toEqual([{ request_id: "r-trust", cancelled: true }]);
});

test("a person approves at the terminal; a program only refuses, and a request nobody asked goes nowhere", async () => {
  await ask([shellQuestion, colourQuestion]);
  expect(errorOf(await outside.answerQuestion({ session: id, request_id: "r-shell", answer: "yes" }))).toMatchObject({ code: "sender_not_allowed", title: shellQuestion.title, permission: true });
  expect(errorOf(await outside.answerQuestion({ session: id, request_id: "r-elsewhere", answer: "yes" }))).toMatchObject({ code: "not_found" });
  expect(handed).toEqual([]);
  ok(await outside.answerQuestion({ session: id, request_id: "r-colour", answer: "red" }));
  ok(await outside.answerQuestion({ session: id, request_id: "r-shell", answer: "yes", person: true }));
  expect(handed).toEqual([
    { request_id: "r-colour", value: "Red" },
    { request_id: "r-shell", confirmed: true },
  ]);
});

test("the session itself refuses a yes that does not come from the person, whatever the caller checked", async () => {
  await ask([shellQuestion]);
  const { socket, secret } = (await store.read((tx) => tx.one("SELECT socket, secret FROM sessions WHERE id = ?", id)))!;
  const { request } = await import("../../src/thread/endpoint.ts");
  const address = { socket: String(socket), secret: String(secret) };
  for (const via of [undefined, "binding", "program"]) expect(await request(address, "answer", { request_id: "r-shell", text: "yes", via })).toEqual({ taken: false, reason: "sender_not_allowed" });
  expect(handed).toEqual([]);
});

test("the terminal confirmation asks only a person at a terminal", async () => {
  const terminal = (typed: string, tty = true) => {
    const input = Object.assign(new PassThrough(), { isTTY: tty });
    const output = Object.assign(new PassThrough(), { isTTY: tty });
    input.end(typed);
    return { input, output };
  };
  expect(await personConfirms("Allow bash?", "yes", terminal("yes\n"))).toBe(true);
  expect(await personConfirms("Allow bash?", "yes", terminal("no\n"))).toBe(false);
  expect(await personConfirms("Allow bash?", "yes", terminal(""))).toBe(false);
  expect(await personConfirms("Allow bash?", "yes", terminal("yes\n", false))).toBe(false);
});

test("the questions about permission are those numaru and the engine ask with these titles", () => {
  for (const title of ["Allow bash?", "Allow edit?\npath", "Run shell command?", "Change safety settings", "Execute this plan?", "Merge task changes?", "Send process input?", "Restore command monitor?", "Keep memory: style"])
    expect(decidesPermission({ title })).toBe(true);
  for (const title of ["Which colour?", "Allowed?", "Allow", "Run shell command"]) expect(decidesPermission({ title })).toBe(false);
  // A title that changes where it is asked must change here too.
  const root = join(import.meta.dir, "../../src");
  const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.startsWith("thread/"))
    .map((file) => readFileSync(join(root, file), "utf8"))
    .join("\n");
  // A new confirmation has to be entered in the list, or in this one when it decides about nothing that runs or changes.
  const harmless: string[] = [];
  const asked = [...sources.matchAll(/ui\.confirm\(\s*"([^"]+)"/g)].map((match) => match[1]!);
  expect(asked.length).toBeGreaterThan(10);
  expect([...new Set(asked)].filter((title) => !permissionTitles.has(title) && !harmless.includes(title))).toEqual([]);
  for (const title of permissionTitles) expect(sources.includes(`"${title}"`) ? title : `${title} is asked nowhere`).toBe(title);
});

const deliveries = () => fake.sent.filter(({ type }) => type === "thread-delivery");
const deliveryId = (at: number) => /delivery=(\S+)/.exec(deliveries()[at]!.text)![1]!;
async function begin(at: number): Promise<void> {
  fake.idle = false;
  await fake.fire("agent_start", {});
  await fake.fire("message_start", { message: { role: "custom", customType: "layer:numaru:thread-delivery", details: { delivery_id: deliveryId(at) } } });
}
async function settle(): Promise<void> {
  await fake.fire("message_end", { message: { role: "assistant", content: [] } });
  await fake.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
  await fake.fire("agent_before_settle", { continue: false });
  fake.idle = true;
  await fake.fire("agent_settled", { aborted: false });
}
const stopped = () => fake.emitted.some(({ name, data }) => name === "thread_host" && (data as { stop?: boolean }).stop === true);
const states = () => store.read((tx) => tx.all("SELECT id, state, reason FROM messages WHERE target = ? ORDER BY seq", id));

test("a close leaves no message unread: it is refused, naming them, unless it is forced", async () => {
  fake.draft = "half a sen";
  const waiting = ok(await outside.send({ thread: id, text: "later" }));
  expect(errorOf(await outside.close({ thread: id }))).toMatchObject({ code: "turn_active", pending_deliveries: [waiting.delivery_id], retry_with: { force: true } });
  await new Promise((done) => setTimeout(done, 100));
  expect(stopped()).toBe(false);
  const closed = ok(await outside.close({ thread: id, force: true }));
  expect(closed).toMatchObject({ closed: true, reason: "closed", dropped_deliveries: [waiting.delivery_id] });
  expect(await states()).toEqual([{ id: waiting.delivery_id, state: "refused", reason: "target_closed" }]);
  await until(stopped);
});

test("what the engine was given but has not read counts as unread; once read, a close stops the turn", async () => {
  const given = ok(await outside.send({ thread: id, text: "go" }));
  expect(errorOf(await outside.close({ thread: id }))).toMatchObject({ code: "turn_active", pending_deliveries: [given.delivery_id] });
  await begin(0);
  expect(ok(await outside.close({ thread: id }))).toMatchObject({ closed: true, dropped_deliveries: [] });
  await until(stopped);
});

test("a graceful close lets the turn end, refuses what comes meanwhile, and gives up in time", async () => {
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  expect(errorOf(await outside.close({ thread: id, graceful: true, wait_ms: 300 }))).toMatchObject({ code: "turn_active", reason: "still_running" });
  expect(stopped()).toBe(false);
  expect(ok(await outside.send({ thread: id, text: "still open" })).delivery.kind).toBe("steered");
  const closing = outside.close({ thread: id, graceful: true, wait_ms: 5000 });
  await new Promise((done) => setTimeout(done, 100));
  expect(errorOf(await outside.send({ thread: id, text: "too late" }))).toMatchObject({ code: "not_resumable" });
  await settle();
  expect(ok(await closing)).toMatchObject({ closed: true, reason: "closed" });
  await until(stopped);
});

test("a session that closes itself ends after its turn", async () => {
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  expect(JSON.parse(text(await fake.call("thread_close", {})))).toMatchObject({ kind: "ok", closed: true, reason: "after_turn" });
  await new Promise((done) => setTimeout(done, 100));
  expect(stopped()).toBe(false);
  await settle();
  await until(stopped);
});

test("an interruption stops what its turn started in the background, and a repeated one with the same key is told the first answer", async () => {
  const earlier = fake.api.jobs.start({ title: "older", run: (signal) => new Promise((done) => signal.addEventListener("abort", () => done("x"))) });
  ok(await outside.send({ thread: id, text: "go" }));
  await begin(0);
  const command = fake.api.jobs.start({ title: "sleep 60", run: (signal) => new Promise((done) => signal.addEventListener("abort", () => done("x"))) });
  fake.childScript = (_options, signal) => new Promise((done) => signal?.addEventListener("abort", () => done("stopped")));
  const helper = fake.api.children.spawn({ prompt: "look", title: "reader" });
  const first = ok(await outside.interrupt({ thread: id, idempotency_key: "stop-1" }));
  expect(first).toMatchObject({ interrupted: true, deduplicated: false });
  expect(first.background).toEqual([
    { id: command.id, title: "sleep 60", kind: "job" },
    { id: helper.id, title: "reader", kind: "helper" },
  ]);
  await until(() => command.state() === "cancelled" && helper.state() === "cancelled");
  expect(earlier.state()).toBe("running");
  expect(ok(await outside.interrupt({ thread: id, idempotency_key: "stop-1" }))).toMatchObject({ interrupted: true, deduplicated: true, background: first.background });
  earlier.cancel();
});
