import { afterEach, beforeEach, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { databaseFile } from "../../src/thread/db.ts";
import { answer, LockWait } from "../../src/thread/errors.ts";
import { admitted, claim, enqueue, findMessage, once, reconcile, refuse, sweep } from "../../src/thread/messages.ts";
import type { Holder } from "../../src/thread/process.ts";
import { agent, errorOf, ok, send, world } from "./support.ts";

let w: ReturnType<typeof world>;
beforeEach(() => void (w = world()));
afterEach(() => w.end());
const self: Holder = { pid: process.pid, started: null, instance: "me" };
const none = { pending: new Set<string>(), seen: new Set<string>() };
const nothing = () => new Set<string>();
const state = (id: string) => w.store.read((tx) => findMessage(tx, id)?.state);
const trying = async (...args: Parameters<typeof send>) => errorOf(await answer(() => send(...args)));
/** Lets a session take what waits, as its receiver would. */
async function take(target: string): Promise<void> {
  for (const { id } of await reconcile(w.store, target, self, none, nothing)) {
    await claim(w.store, id, self, "follow_up");
    await admitted(w.store, id, self, "started", 7);
  }
}

test("messages wait in order and tell what became of them", async () => {
  const first = ok(await send(w.store, agent("a"), "b", { body: "one" }));
  const second = ok(await send(w.store, agent("a"), "b", { body: "two" }));
  expect(first.delivery).toEqual({ kind: "queued_offline", queue_position: 1 });
  expect(second.delivery).toEqual({ kind: "queued_offline", queue_position: 2 });
  const waiting = await reconcile(w.store, "b", self, none, nothing);
  expect(waiting.map(({ body }) => body)).toEqual(["one", "two"]);
  expect(await claim(w.store, first.delivery_id, self, "follow_up")).toBe(true);
  expect(await claim(w.store, first.delivery_id, self, "follow_up")).toBe(false);
  await admitted(w.store, first.delivery_id, self, "started", 9);
  await reconcile(w.store, "b", self, { pending: new Set(), seen: new Set([first.delivery_id]) }, nothing);
  expect(await state(first.delivery_id)).toBe("applied");
  expect(await state(second.delivery_id)).toBe("queued");
});

test("the same key sends once, other text under it is refused", async () => {
  const first = ok(await send(w.store, agent("a"), "b", { key: "x" }));
  const again = ok(await send(w.store, agent("a"), "b", { key: "x" }));
  expect(again).toEqual({ ...first, deduplicated: true });
  expect(await trying(w.store, agent("a"), "b", { key: "x", body: "other" })).toMatchObject({ code: "idempotency_conflict" });
  expect(ok(await send(w.store, agent("c"), "b", { key: "x" })).deduplicated).toBe(false);
});

test("a sender that never heard back learns the truth from the row, and nothing is sent twice", async () => {
  const request = { sender: agent("a"), target: "b", body: "hello", mode: "auto" as const, key: "lost" };
  const written = (await enqueue(w.store, request)) as { fresh: string };
  expect(await trying(w.store, agent("a"), "b", { key: "lost" })).toMatchObject({ code: "idempotency_in_progress" });
  await w.store.write((tx) => tx.run("UPDATE receipts SET instance = 'a dead process'"));
  expect(await trying(w.store, agent("a"), "b", { key: "lost" })).toMatchObject({ code: "idempotency_uncertain", delivery_id: written.fresh, state: "queued" });

  const second = (await enqueue(w.store, { ...request, key: "taken" })) as { fresh: string };
  await take("b");
  const known = ok(await send(w.store, agent("a"), "b", { key: "taken" }));
  expect(known).toMatchObject({ delivery_id: second.fresh, delivery: { kind: "started", turn_id: "7" }, deduplicated: true });
  expect(await w.store.read((tx) => tx.one("SELECT count(*) AS n FROM messages")?.n)).toBe(2);
});

test("exchanges cannot run in circles", async () => {
  expect(await trying(w.store, agent("a"), "a")).toMatchObject({ code: "loop_detected", guard: "self_send" });
  const route = ["a", "b", "c", "d", "e"];
  let cause: string | undefined;
  for (const [at, from] of route.slice(0, 4).entries()) {
    const sent = ok(await send(w.store, agent(from, { cause }), route[at + 1]!));
    await take(route[at + 1]!);
    cause = sent.delivery_id;
    if (at === 1) expect(await trying(w.store, agent("c", { cause }), "a")).toMatchObject({ guard: "cycle" });
  }
  expect(await trying(w.store, agent("e", { cause }), "f")).toMatchObject({ code: "loop_detected", guard: "hop_limit" });
  expect(await trying(w.store, agent("x", { cause }), "f")).toMatchObject({ code: "invalid_arguments", guard: "unknown_cause" });
  // A direct reply is a circle too. A new exchange is not.
  const hello = ok(await send(w.store, agent("m"), "n"));
  await take("n");
  expect(await trying(w.store, agent("n", { cause: hello.delivery_id }), "m")).toMatchObject({ guard: "cycle" });
  ok(await send(w.store, agent("n"), "m"));
  w.tick(8 * 24 * 3600_000);
  expect(await trying(w.store, agent("n", { cause: hello.delivery_id }), "z")).toMatchObject({ guard: "chain_expired" });
});

test("one sender gets eight messages through at once, then one every five seconds", async () => {
  for (let at = 0; at < 8; at++) ok(await send(w.store, agent("a"), "b"));
  expect(await trying(w.store, agent("a"), "b")).toMatchObject({ code: "overloaded", budget: "pair_rate", retry_after_ms: 5000 });
  ok(await send(w.store, agent("other"), "b"));
  w.tick(5000);
  ok(await send(w.store, agent("a"), "b"));
  expect(await trying(w.store, agent("a"), "b")).toMatchObject({ code: "overloaded" });
});

test("one turn reaches sixteen sessions, a session keeps 128 messages or 1 MiB", async () => {
  const sender = agent("a", { turn: "1" });
  for (let at = 0; at < 16; at++) ok(await send(w.store, sender, `t${at}`));
  expect(await trying(w.store, sender, "t16")).toMatchObject({ code: "overloaded", budget: "fanout" });
  ok(await send(w.store, sender, "t3"));
  ok(await send(w.store, agent("a", { turn: "2" }), "t16"));
  for (let at = 0; at < 128; at++) ok(await send(w.store, agent(`s${at}`), "full"));
  expect(await trying(w.store, agent("late"), "full")).toMatchObject({ code: "queue_full" });
  ok(await send(w.store, agent("a"), "big", { body: "x".repeat(1024 * 1024) }));
  expect(await trying(w.store, agent("b"), "big", { body: "x" })).toMatchObject({ code: "queue_full" });
});

test("a message nobody takes within a day is refused", async () => {
  const sent = ok(await send(w.store, agent("a"), "b"));
  w.tick(24 * 3600_000);
  expect(await reconcile(w.store, "b", self, none, nothing)).toEqual([]);
  expect(await state(sent.delivery_id)).toBe("refused");
});

test("what a dead process had claimed is delivered once, a live one keeps it", async () => {
  const ids: string[] = [];
  for (let at = 0; at < 3; at++) ids.push(ok(await send(w.store, agent("a"), "b")).delivery_id);
  const dead: Holder = { pid: 2 ** 22 + 1, started: null, instance: "gone" };
  const alive: Holder = { pid: process.ppid, started: null, instance: "busy" };
  await claim(w.store, ids[0]!, dead, "follow_up");
  await claim(w.store, ids[1]!, dead, "follow_up");
  await claim(w.store, ids[2]!, alive, "follow_up");
  const back = await reconcile(w.store, "b", self, none, () => new Set([ids[0]!]));
  expect(back.map(({ id }) => id)).toEqual([ids[1]!]);
  expect(await state(ids[0]!)).toBe("applied");
  expect(await state(ids[2]!)).toBe("admitting");
});

test("a refused message says why, also when asked again", async () => {
  const request = { sender: agent("a"), target: "b", body: "now", mode: "steer" as const, expected_turn: 3, key: "s" };
  const written = (await enqueue(w.store, request)) as { fresh: string };
  await refuse(w.store, written.fresh, "turn_conflict");
  expect(await trying(w.store, agent("a"), "b", { body: "now", mode: "steer", expected_turn: 3, key: "s" })).toMatchObject({ code: "turn_conflict", delivery_id: written.fresh });
});

test("a keyed call acts once; a refusal frees its key, a crash does not", async () => {
  let runs = 0;
  const act = (key: string, work: () => Promise<{ kind: "ok"; n: number }>) => once(w.store, "p", "op", key, { a: 1 }, work);
  const good = async () => ({ kind: "ok" as const, n: ++runs });
  expect(await act("k", good)).toEqual({ kind: "ok", n: 1, deduplicated: false });
  expect(await act("k", good)).toEqual({ kind: "ok", n: 1, deduplicated: true });
  expect(errorOf(await once(w.store, "p", "op", "k", { a: 2 }, good))).toMatchObject({ code: "idempotency_conflict" });
  await expect(act("c", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  expect(errorOf(await act("c", good))).toMatchObject({ code: "idempotency_uncertain" });
  await expect(act("l", () => Promise.reject(new LockWait("busy")))).rejects.toThrow("busy");
  expect(await act("l", good)).toMatchObject({ n: 2 });
});

test("a change waits for the lock of another process and gives up without a trace", async () => {
  ok(await send(w.store, agent("a"), "b"));
  const other = new DatabaseSync(databaseFile(w.dir));
  other.exec("BEGIN IMMEDIATE");
  setTimeout(() => other.exec("COMMIT"), 150);
  ok(await send(w.store, agent("a"), "b"));
  other.exec("BEGIN IMMEDIATE");
  await expect(w.store.write(() => 1, 100)).rejects.toBeInstanceOf(LockWait);
  other.exec("COMMIT");
  other.close();
});

test("old rows go, and what somebody may still ask for stays", async () => {
  const sent = ok(await send(w.store, agent("a"), "b"));
  await refuse(w.store, sent.delivery_id, "turn_conflict");
  const open = ok(await send(w.store, agent("a"), "c"));
  w.tick(31 * 24 * 3600_000);
  await w.store.write((tx) => sweep(w.store, tx));
  expect(await state(sent.delivery_id)).toBeUndefined();
  expect(await state(open.delivery_id)).toBe("queued");
  const left = await w.store.read((tx) => ["receipts", "chains", "links", "buckets"].map((table) => tx.one(`SELECT count(*) AS n FROM ${table}`)?.n));
  expect(left).toEqual([0, 0, 0, 0]);
});
