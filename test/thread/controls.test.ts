// What another program can do to a session besides writing to it: take a message back, change its model and level, stop
// it, read it by its file; and how the socket and `nmr thread` answer.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createConnection } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { waiting } from "../../src/core/waiting.ts";
import type { ThreadsService } from "../../src/services.ts";
import { main } from "../../src/thread/cli.ts";
import { createClient } from "../../src/thread/client.ts";
import { databaseFile, openStore, type Store } from "../../src/thread/db.ts";
import { request } from "../../src/thread/endpoint.ts";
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
async function begin(): Promise<void> {
  fake.idle = false;
  await fake.fire("agent_start", {});
  const delivery = /delivery=(\S+)/.exec(deliveries()[0]!.text)![1]!;
  await fake.fire("message_start", { message: { role: "custom", customType: "layer:numaru:thread-delivery", details: { delivery_id: delivery } } });
}

test("a sender takes back what still waits; what began is too late, and nobody else may", async () => {
  saveSession(join(fake.home, ".numaru", "agent"), "peer", { cwd: fake.home, name: "Peer" });
  const waits = ok(await outside.send({ thread: "peer", text: "never mind", idempotency_key: "k1" }));
  expect(ok(await outside.retract({ thread: "peer", delivery_id: waits.delivery_id }))).toMatchObject({ retracted: true, reason: "retracted", status: "canceled" });
  expect(errorOf(await outside.send({ thread: "peer", text: "never mind", idempotency_key: "k1" }))).toMatchObject({ code: "not_resumable" });
  expect(ok(await outside.read({ thread: "peer", delivery_id: waits.delivery_id })).delivery).toMatchObject({ state: "refused", reason: "retracted" });
  const other = ok(await send(store, agent("someone"), "peer"));
  expect(errorOf(await outside.retract({ thread: "peer", delivery_id: other.delivery_id }))).toMatchObject({ code: "scope_denied", reason: "not_sender" });
  expect(errorOf(await outside.retract({ thread: id, delivery_id: other.delivery_id }))).toMatchObject({ code: "not_found" });

  const started = ok(await outside.send({ thread: id, text: "go" }));
  expect(ok(await outside.retract({ thread: id, delivery_id: started.delivery_id }))).toMatchObject({ retracted: false, reason: "too_late", status: "running" });
  await begin();
  const { turn_id } = ok(await outside.list()).threads[0] as { turn_id: string };
  const steered = ok(await outside.send({ thread: id, text: "and this", mode: "steer", expected_turn_id: turn_id }));
  expect(errorOf(await outside.retract({ thread: id, delivery_id: steered.delivery_id }))).toMatchObject({ code: "invalid_arguments", reason: "steer_not_retractable" });
});

test("a model takes its level behind a colon or as reasoning, and a provider nobody signed in to is named", async () => {
  fake.models.push({ provider: "other", id: "second" });
  expect(await call("thread_set_model", { thread: id, model: "other/second:high" })).toMatchObject({ kind: "ok", model: { provider: "other", id: "second" }, thinking: "high" });
  expect(fake.thinking).toBe("high");
  expect(await call("thread_set_model", { thread: id, model: "main", reasoning: "low" })).toMatchObject({ kind: "ok", model: { id: "main" }, thinking: "low" });
  expect(fake.thinking).toBe("low");
  expect(await call("thread_set_model", { thread: id, model: "main:high", reasoning: "low" })).toMatchObject({ error: { code: "invalid_arguments", details: { conflicts_with: "model" } } });
  expect(await call("thread_set_model", { thread: id, model: "main:max" })).toMatchObject({ error: { code: "thinking_level_unsupported", details: { model: "fake/main", supported: ["off", "low", "high"] } } });
  expect(await call("thread_set_model", { thread: id, model: "absent/model" })).toMatchObject({
    error: { code: "model_not_found", details: { reason: "provider_not_configured", provider: "absent", available_providers: ["fake", "other"] } },
  });
  expect(await call("thread_set_model", { thread: id, model: "absent" })).toMatchObject({ error: { code: "model_not_found", details: { available: ["fake/main", "other/second"] } } });
});

test("a session in a terminal is closed by its user, not from outside", async () => {
  fake.mode = "tui";
  await fake.fire("session_start", { reason: "startup" });
  await until(async () => (ok(await outside.list()).threads[0] as { surface: string } | undefined)?.surface === "terminal");
  expect(errorOf(await outside.close({ thread: id }))).toMatchObject({ code: "unsupported", surface: "terminal" });
  expect(errorOf(await outside.close({ thread: "nobody" }))).toMatchObject({ code: "not_found" });
});

test("the socket refuses a request it does not know, a field it does not take and a field of another form", async () => {
  const { socket, secret } = (await store.read((tx) => tx.one("SELECT socket, secret FROM sessions WHERE id = ?", id)))!;
  const address = { socket: String(socket), secret: String(secret) };
  await expect(request(address, "info", { verbose: true })).rejects.toThrow("invalid_request: info takes no field");
  await expect(request(address, "rename", { name: 7 })).rejects.toThrow("invalid_request: name must be string");
  await expect(request(address, "explode")).rejects.toThrow("invalid_request: there is no request");
  await expect(request(address, "info").then(() => "answered")).resolves.toBe("answered");
  const raw = (line: object) =>
    new Promise<string>((done) => {
      const connection = createConnection(address.socket, () => connection.write(`${JSON.stringify(line)}\n`));
      let answer = "";
      connection.on("data", (chunk) => (answer += String(chunk)));
      connection.on("close", () => done(answer.trim()));
    });
  expect(JSON.parse(await raw({ secret: address.secret, type: "info", data: {}, as: "admin" }))).toMatchObject({ ok: false, error: 'invalid_request: unknown field "as"' });
  expect(JSON.parse(await raw({ secret: address.secret, type: "info", data: "all" }))).toMatchObject({ ok: false, error: "invalid_request: data must be an object" });
});

test("a saved session is read by the path of its file", async () => {
  const agentDir = join(fake.home, ".numaru", "agent");
  const file = saveSession(agentDir, "peer", { cwd: fake.home, entries: [{ type: "message", id: "m1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", message: { role: "user", content: "from the file" } }] });
  const read = ok(await outside.read({ thread: file }));
  expect([read.thread_id, read.items.map(({ content }) => content)]).toEqual(["peer", ["from the file"]]);
  expect(errorOf(await outside.read({ thread: "./nothing.jsonl" }))).toMatchObject({ code: "not_found" });
  const elsewhere = saveSession(agentDir, "far", { cwd: "/elsewhere" });
  expect(errorOf(await outside.read({ thread: elsewhere }))).toMatchObject({ code: "scope_denied" });
  expect(ok(await outside.read({ thread: elsewhere, all_scope: true })).thread_id).toBe("far");
});

test("nmr thread sends under a collapse key, and a wait that runs out or is stopped ends with 124 or 130", async () => {
  saveSession(join(fake.home, ".numaru", "agent"), "peer", { cwd: fake.home });
  const root = join(fake.home, ".numaru");
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => void lines.push(line);
  const run = async (...args: string[]) => {
    process.exitCode = 0;
    const previous = process.cwd();
    process.chdir(fake.home);
    try {
      await main([...args, "--json"], root);
    } finally {
      process.chdir(previous);
    }
    const code = process.exitCode;
    process.exitCode = 0;
    return { code, result: JSON.parse(lines.at(-1)!) as Record<string, unknown> };
  };
  try {
    await run("send", "peer", "1 of 2", "--collapse-key", "status");
    expect((await run("send", "peer", "2 of 2", "--collapse-key", "status")).result).toMatchObject({ kind: "ok" });
    expect(await store.read((tx) => tx.all("SELECT body, state FROM messages WHERE target = 'peer' ORDER BY seq"))).toEqual([
      { body: "1 of 2", state: "refused" },
      { body: "2 of 2", state: "queued" },
    ]);
    ok(await outside.send({ thread: id, text: "go" }));
    await begin();
    expect(await run("read", id, "--wait-ms", "300")).toMatchObject({ code: 124, result: { wait: { outcome: "timeout" } } });
    setTimeout(() => process.emit("SIGINT"), 300);
    expect(await run("read", id, "--wait-ms", "20000")).toMatchObject({ code: 130, result: { wait: { outcome: "cancelled" } } });
    expect((await run("read", id)).code).toBe(0);
  } finally {
    console.log = log;
  }
});

test("a turn that begins before the engine can list its background work still ends as usual", async () => {
  const list = fake.api.jobs.list;
  fake.api.jobs.list = () => {
    throw new Error("the session has not started yet");
  };
  try {
    ok(await outside.send({ thread: id, text: "go" }));
    await begin();
    await fake.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
    await fake.fire("agent_before_settle", { continue: false });
    fake.idle = true;
    await fake.fire("agent_settled", { aborted: false });
    expect(ok(await outside.list()).threads[0]).toMatchObject({ state: "idle" });
  } finally {
    fake.api.jobs.list = list;
  }
});

test("a new session in a worktree outside a repository is refused before anything is opened", async () => {
  expect(await call("thread_create", { prompt: "go", worktree: { branch: "night" } })).toMatchObject({ error: { code: "invalid_arguments", details: { reason: "not_a_git_repo" } } });
  expect(await call("thread_create", { cwd: "missing-folder", worktree: {} })).toMatchObject({ error: { code: "invalid_arguments", details: { reason: "folder_missing" } } });
  expect(ok(await outside.list({ all_scope: true })).threads).toHaveLength(1);
});

test("a cancelled call stops waiting for the store that another process holds, and says so", async () => {
  saveSession(join(fake.home, ".numaru", "agent"), "other", { cwd: fake.home, name: "other" });
  const other = new DatabaseSync(databaseFile(join(fake.home, ".numaru", "agent")));
  other.exec("BEGIN IMMEDIATE");
  try {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const began = Date.now();
    const sent = JSON.parse(text(await fake.call("thread_send", { thread: "other", message: "hello" }, stop.signal)));
    expect([sent.error?.code, sent.error?.details, Date.now() - began < 2000]).toEqual(["overloaded", { budget: "cancelled" }, true]);
  } finally {
    other.exec("ROLLBACK");
    other.close();
  }
});
