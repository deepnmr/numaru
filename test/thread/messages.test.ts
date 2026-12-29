import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { databaseFile, openStore } from "../../src/thread/db.ts";
import { answer, fail, LockWait } from "../../src/thread/errors.ts";
import { admitted, claim, enqueue, sentResult, fateOf, findMessage, handBack, keepWaiting, once, reconcile, refuse, sweep } from "../../src/thread/messages.ts";
import type { Holder } from "../../src/thread/holder.ts";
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
    await claim(w.store, id, self, null, "follow_up");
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
  expect(await claim(w.store, first.delivery_id, self, null, "follow_up")).toBe(true);
  expect(await claim(w.store, first.delivery_id, self, null, "follow_up")).toBe(false);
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

test("sessions answer each other as long as they like; only writing to oneself is refused", async () => {
  expect(await trying(w.store, agent("a"), "a")).toMatchObject({ code: "loop_detected", guard: "self_send" });
  let cause: string | undefined;
  let first: string | undefined;
  for (let at = 0; at < 70; at++) {
    const [from, to] = at % 2 === 0 ? ["a", "b"] : ["b", "a"];
    const sent = ok(await send(w.store, agent(from!, { cause, turn: "1" }), to!));
    first ??= sent.delivery_id;
    await take(to!);
    cause = sent.delivery_id;
    // The pair budget is a rate, not a count.
    w.tick(5000);
  }
  const row = (id: string) => w.store.read((tx) => findMessage(tx, id));
  expect((await row(cause!))!.hop).toBe(70);
  expect((await row(cause!))!.chain).toBe((await row(first!))!.chain);
  expect(await trying(w.store, agent("x", { cause }), "f")).toMatchObject({ code: "invalid_arguments", guard: "unknown_cause" });
  // A week later the exchange goes on under a new chain and keeps counting.
  w.tick(8 * 24 * 3600_000);
  const late = await row(ok(await send(w.store, agent("a", { cause }), "b")).delivery_id);
  expect(late!.hop).toBe(71);
  expect(late!.chain).not.toBe((await row(first!))!.chain);
  expect(await w.store.read((tx) => tx.one("SELECT count(*) AS n FROM chains WHERE id = ? AND expires_at > ?", late!.chain, w.store.now())?.n)).toBe(1);
});

test("one sender gets eight messages through at once, then one every five seconds", async () => {
  for (let at = 0; at < 8; at++) ok(await send(w.store, agent("a"), "b"));
  expect(await trying(w.store, agent("a"), "b")).toMatchObject({ code: "overloaded", budget: "pair_rate", retry_after_ms: 5000 });
  ok(await send(w.store, agent("other"), "b"));
  w.tick(5000);
  ok(await send(w.store, agent("a"), "b"));
  expect(await trying(w.store, agent("a"), "b")).toMatchObject({ code: "overloaded" });
});

test("one turn reaches any number of sessions; a session keeps 128 messages or 1 MiB, and 16 steering ones or 256 KiB beside them", async () => {
  const sender = agent("a", { turn: "1" });
  for (let at = 0; at < 20; at++) ok(await send(w.store, sender, `t${at}`));
  const steer = (from: string, target: string, body = "now") => send(w.store, agent(from), target, { mode: "steer", expected_turn: 1, body });
  for (let at = 0; at < 16; at++) ok(await steer(`s${at}`, "full"));
  for (let at = 0; at < 128; at++) ok(await send(w.store, agent(`s${at}`), "full"));
  expect(await trying(w.store, agent("late"), "full")).toMatchObject({ code: "queue_full", lane: "follow_up", max_messages: 128 });
  expect(await trying(w.store, agent("late"), "full", { mode: "steer", expected_turn: 1 })).toMatchObject({ code: "queue_full", lane: "steer", max_messages: 16 });
  ok(await steer("a", "wide", "x".repeat(300 * 1024)));
  expect(errorOf(await answer(() => steer("b", "wide", "x")))).toMatchObject({ code: "queue_full", lane: "steer", max_bytes: 256 * 1024 });
  ok(await steer("a", "half", "x".repeat(128 * 1024)));
  ok(await steer("b", "half", "x".repeat(128 * 1024)));
  expect(errorOf(await answer(() => steer("c", "half", "x")))).toMatchObject({ code: "queue_full", lane: "steer" });
  ok(await send(w.store, agent("a"), "big", { body: "x".repeat(1024 * 1024) }));
  expect(await trying(w.store, agent("b"), "big", { body: "x" })).toMatchObject({ code: "queue_full" });
});

test("a newer message under a collapse key takes the place of one that still waits", async () => {
  const status = (body: string, key: string, from = "a") => send(w.store, agent(from), "b", { body, key, collapse_key: "status" });
  const first = ok(await status("1 of 3", "c1"));
  const second = ok(await status("2 of 3", "c2"));
  ok(await status("other sender", "c3", "c"));
  expect(await state(first.delivery_id)).toBe("refused");
  expect(await trying(w.store, agent("a"), "b", { body: "1 of 3", key: "c1", collapse_key: "status" })).toMatchObject({ code: "not_resumable", delivery_id: first.delivery_id });
  expect((await reconcile(w.store, "b", self, none, nothing)).map(({ body }) => body)).toEqual(["2 of 3", "other sender"]);
  await take("b");
  const third = ok(await status("3 of 3", "c4"));
  expect(third).toMatchObject({ delivery_id: second.delivery_id, deduplicated: true, collapsed: true });
  expect(ok(await status("3 of 3", "c4"))).toMatchObject({ delivery_id: second.delivery_id, collapsed: true });
  expect(await w.store.read((tx) => tx.one("SELECT count(*) AS n FROM messages WHERE body = '3 of 3'")?.n)).toBe(0);
});

test("a message nobody takes within a day is refused", async () => {
  const sent = ok(await send(w.store, agent("a"), "b"));
  w.tick(24 * 3600_000);
  expect(await reconcile(w.store, "b", self, none, nothing)).toEqual([]);
  expect(await state(sent.delivery_id)).toBe("refused");
  const told = await w.store.read((tx) => sentResult(tx, findMessage(tx, sent.delivery_id)!, false));
  expect(told).toMatchObject({ error: { code: "not_resumable", next_action: "Send it again if it still matters." } });
});

test("every refusal says what to do next in words of its own", async () => {
  const self_ = await answer(() => send(w.store, agent("a"), "a"));
  expect(self_).toMatchObject({ error: { code: "loop_detected", next_action: "A session cannot write to itself. Name another session." } });
  for (const code of ["invalid_arguments", "not_found", "ambiguous_target", "name_conflict", "model_not_found", "internal_error"] as const)
    expect(fail(code, "x").error.next_action).not.toBe(fail("unsupported", "x").error.next_action);
});

test("what a dead process had claimed is delivered once, a live one keeps it", async () => {
  const ids: string[] = [];
  for (let at = 0; at < 3; at++) ids.push(ok(await send(w.store, agent("a"), "b")).delivery_id);
  const dead: Holder = { pid: 2 ** 22 + 1, started: null, instance: "gone" };
  const alive: Holder = { pid: process.ppid, started: null, instance: "busy" };
  await claim(w.store, ids[0]!, dead, null, "follow_up");
  await claim(w.store, ids[1]!, dead, null, "follow_up");
  await claim(w.store, ids[2]!, alive, null, "follow_up");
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
  expect(await state(open.delivery_id)).toBe("refused");
  const left = await w.store.read((tx) => ["receipts", "chains", "links", "buckets"].map((table) => tx.one(`SELECT count(*) AS n FROM ${table}`)?.n));
  expect(left).toEqual([0, 0, 0, 0]);
});

test("the text of an old message is removed only when its row is", async () => {
  const sent = ok(await send(w.store, agent("a"), "b"));
  await refuse(w.store, sent.delivery_id, "turn_conflict");
  const body = join(w.store.dir, "bodies", `${sent.delivery_id}.txt`);
  writePrivateFile(body, "long text");
  w.tick(31 * 24 * 3600_000);
  await expect(
    w.store.write((tx) => {
      sweep(w.store, tx);
      throw new Error("undone");
    }),
  ).rejects.toThrow("undone");
  expect([await state(sent.delivery_id), existsSync(body)]).toEqual(["refused", true]);
  await w.store.write((tx) => sweep(w.store, tx));
  expect([await state(sent.delivery_id), existsSync(body)]).toEqual([undefined, false]);
});

test("messages nobody took in time make room for new ones, though the session never opens again", async () => {
  for (let at = 0; at < 128; at++) ok(await send(w.store, agent(`s${at}`), "closed"));
  w.tick(24 * 3600_000 - 1);
  expect(await trying(w.store, agent("late"), "closed")).toMatchObject({ code: "queue_full" });
  w.tick(1);
  ok(await send(w.store, agent("late"), "closed"));
  expect(await w.store.read((tx) => tx.one("SELECT count(*) AS n FROM messages WHERE state = 'refused' AND reason = 'expired'")?.n)).toBe(128);
});

test("what a dead process held past its time takes no room, what a live one holds does", async () => {
  const dead: Holder = { pid: 2 ** 22 + 1, started: null, instance: "gone" };
  const alive: Holder = { pid: process.ppid, started: null, instance: "busy" };
  for (const [target, holder] of [["one", dead], ["two", alive]] as const)
    for (let at = 0; at < 128; at++) await claim(w.store, ok(await send(w.store, agent(`s${at}`), target)).delivery_id, holder, null, "follow_up");
  expect(await trying(w.store, agent("x"), "one")).toMatchObject({ code: "queue_full" });
  w.tick(24 * 3600_000);
  ok(await send(w.store, agent("x"), "one"));
  expect(await trying(w.store, agent("x"), "two")).toMatchObject({ code: "queue_full" });
});

test("a message goes only to the process the session is entered for", async () => {
  const sent = ok(await send(w.store, agent("a"), "b"));
  await w.store.write((tx) => tx.run("UPDATE sessions SET holder = 'second' WHERE id = 'b'"));
  expect(await claim(w.store, sent.delivery_id, self, "first", "follow_up")).toBe(false);
  expect(await state(sent.delivery_id)).toBe("queued");
  expect(await claim(w.store, sent.delivery_id, self, "second", "follow_up")).toBe(true);
});

test("a process that leaves a session settles what was read and gives back the rest", async () => {
  const ids: string[] = [];
  for (let at = 0; at < 3; at++) ids.push(ok(await send(w.store, agent("a"), "b")).delivery_id);
  const alive: Holder = { pid: process.ppid, started: null, instance: "busy" };
  await claim(w.store, ids[0]!, self, null, "follow_up");
  await claim(w.store, ids[1]!, self, null, "steer");
  await admitted(w.store, ids[1]!, self, "steered", 4);
  await claim(w.store, ids[2]!, alive, null, "follow_up");
  await w.store.write((tx) => handBack(tx, "b", self, new Set([ids[0]!]), w.store.now()));
  expect(await Promise.all(ids.map(state))).toEqual(["applied", "queued", "admitting"]);
  expect(await w.store.read((tx) => findMessage(tx, ids[1]!))).toMatchObject({ lane: null, outcome: null, turn: null, claimed_by: null });
});

test("an open session keeps what it holds back longer than a day", async () => {
  const sent = ok(await send(w.store, agent("a"), "b"));
  await w.store.write((tx) => tx.run("UPDATE sessions SET holder = 'open' WHERE id = 'b'"));
  w.tick(20 * 3600_000);
  expect(await keepWaiting(w.store, "b", "another")).toBe(0);
  expect(await keepWaiting(w.store, "b", "open")).toBe(1);
  w.tick(20 * 3600_000);
  expect((await reconcile(w.store, "b", self, none, nothing)).map(({ id }) => id)).toEqual([sent.delivery_id]);
});

test("only the sender learns what became of a message", async () => {
  const { delivery_id } = ok(await send(w.store, agent("a"), "b"));
  expect(await fateOf(w.store, delivery_id, "session:a")).toEqual({ target: "b", fate: { delivery_id, state: "pending" } });
  await take("b");
  expect(await fateOf(w.store, delivery_id, "session:a")).toEqual({ target: "b", fate: { delivery_id, state: "admitted", turn_id: "7" } });
  expect(await fateOf(w.store, delivery_id, "session:c")).toBeUndefined();
});

test("a change is on the disk before the call that made it returns", async () => {
  expect(await w.store.read((tx) => tx.one("PRAGMA synchronous"))).toEqual({ synchronous: 2 });
});

test("a store of a newer numaru is used only when it says so", async () => {
  ok(await send(w.store, agent("a"), "b"));
  expect(await w.store.read((tx) => tx.one("SELECT value FROM meta WHERE key = 'reader_floor'"))).toEqual({ value: "1" });
  await w.store.write((tx) => tx.all("PRAGMA user_version = 9"));
  await w.store.write((tx) => tx.run("UPDATE meta SET value = '5' WHERE key = 'reader_floor'"));
  const older = openStore(w.dir);
  await expect(older.read((tx) => tx.one("SELECT 1 AS yes"))).rejects.toThrow("newer numaru");
  await w.store.write((tx) => tx.run("UPDATE meta SET value = '4' WHERE key = 'reader_floor'"));
  expect(await older.read((tx) => tx.one("SELECT count(*) AS n FROM messages")?.n)).toBe(1);
  older.close();
});
