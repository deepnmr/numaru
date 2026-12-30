// Following a session live: what a reader is told, in which order and masked how; that a slow or gone reader costs the
// session nothing; and how the reader goes on when the session starts again or another process takes it over.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createConnection } from "node:net";
import { join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { main } from "../../src/thread/cli.ts";
import { createClient, type Following } from "../../src/thread/client.ts";
import { openStore, type Store } from "../../src/thread/db.ts";
import { listen, request, Stream, type Info } from "../../src/thread/endpoint.ts";
import { follow, type Shown } from "../../src/thread/follow.ts";
import { thread } from "../../src/thread/index.ts";
import { boundedQueue, briefArgs, safeCut, streamMasker } from "../../src/thread/watch.ts";
import type { ThreadsService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";
import { errorOf, ok, saveSession } from "./support.ts";

let fake: Fake;
let store: Store;
let outside: ThreadsService & Following;
const id = "session-1";
const until = async (done: () => unknown, tries = 250): Promise<void> => {
  for (let at = 0; at < tries; at++) {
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
const delta = (text: string, contentIndex = 0) => fake.fire("message_update" as never, { assistantMessageEvent: { type: "text_delta", contentIndex, delta: text } } as never);
async function turn(say: () => Promise<unknown>, stopReason = "stop"): Promise<void> {
  fake.idle = false;
  await fake.fire("agent_start", {});
  await say();
  await fake.fire("message_end", { message: { role: "assistant", content: [] } });
  await fake.fire("agent_end", { messages: [{ role: "assistant", stopReason }] });
  fake.idle = true;
  await fake.fire("agent_settled", { aborted: stopReason === "aborted" });
}
function reader() {
  const events: Shown[] = [];
  return { events, show: (event: Shown) => void events.push(event), kinds: () => events.map(({ event }) => event) };
}
const textOf = (events: Shown[]) => events.flatMap((event) => (event.event === "text" ? [event.delta] : [])).join("");

test("a reader gets the state, the text as it is written, the tools, the questions and the end of the turn, masked as thread_read masks", async () => {
  const seen = reader();
  const following = outside.follow({ thread: id }, seen.show);
  await until(() => seen.events.length > 0);
  expect(seen.events[0]).toMatchObject({ event: "state", cause: "start", thread_id: id, phase: "idle" });
  await turn(async () => {
    await delta("Here is the key sk-ant-");
    await delta("abcdefghijklmnopqrstuvwxyz0123 and ");
    await delta("more.", 1);
    await fake.fire("tool_execution_start", { toolCallId: "c1", toolName: "bash", args: { command: `curl -H "Authorization: Bearer ${"t".repeat(30)}" https://example.com\n&& echo done` } });
    await fake.fire("ui_prompt_start", {});
    await fake.fire("ui_prompt_end", {});
    await fake.fire("tool_execution_end", { toolCallId: "c1", toolName: "bash", result: {}, isError: true });
  });
  const result = ok(await following);
  expect(result).toMatchObject({ thread_id: id, end: "turn_ended", outcome: "completed", dropped: 0, reconnects: 0 });
  expect(seen.kinds()).toEqual(["state", "turn_start", "text", "text", "text", "text", "tool_start", "waiting", "waiting", "tool_end", "turn_end"]);
  expect(textOf(seen.events)).toBe("Here is the key [masked:provider-key] and \nmore.");
  const start = seen.events.find((event) => event.event === "tool_start")!;
  expect(start).toMatchObject({ tool_call_id: "c1", name: "bash" });
  expect(JSON.stringify(start)).not.toContain("tttttttttt");
  expect((start as { args: string }).args).toContain("[masked:bearer-token]");
  expect(seen.events.filter((event) => event.event === "waiting")).toEqual([
    { event: "waiting", questions: [], open: 1 },
    { event: "waiting", questions: [], open: 0 },
  ]);
  expect(seen.events.at(-1)).toEqual({ event: "turn_end", turn_id: (seen.events[1] as { turn_id: string }).turn_id, outcome: "completed" });
});

test("a reader that comes in the middle of a turn follows that turn; until_closed goes on to the close", async () => {
  fake.idle = false;
  await fake.fire("agent_start", {});
  const seen = reader();
  const following = outside.follow({ thread: id }, seen.show);
  await until(() => seen.events.length > 0);
  const [state] = seen.events as [Shown & { turn_id: string; phase: string }];
  expect(state.phase).toBe("mid_turn");
  await fake.fire("agent_end", { messages: [{ role: "assistant", stopReason: "aborted" }] });
  fake.idle = true;
  await fake.fire("agent_settled", { aborted: true });
  expect(ok(await following)).toMatchObject({ end: "turn_ended", turn_id: state.turn_id, outcome: "cancelled" });

  const long = reader();
  const closing = outside.follow({ thread: id, until_closed: true }, long.show);
  await until(() => long.events.length > 0);
  await turn(() => delta("one"));
  await turn(() => delta("two"));
  await fake.fire("session_shutdown", { reason: "quit" });
  expect(ok(await closing)).toMatchObject({ end: "closed" });
  expect(long.kinds().filter((kind) => kind === "turn_end")).toHaveLength(2);
  expect(long.events.at(-1)).toEqual({ event: "closed", reason: "quit" });
  await fake.fire("session_start", { reason: "startup" });
});

test("a session that starts again is followed on with a fresh state", async () => {
  const seen = reader();
  const following = outside.follow({ thread: id, until_closed: true }, seen.show);
  await until(() => seen.events.length > 0);
  await fake.fire("session_shutdown", { reason: "reload" });
  await fake.fire("session_start", { reason: "reload" });
  await until(() => seen.events.filter(({ event }) => event === "state").length === 2);
  await turn(() => delta("after the restart"));
  await fake.fire("session_shutdown", { reason: "quit" });
  const result = ok(await following);
  expect(result).toMatchObject({ end: "closed", reconnects: 1 });
  expect(seen.events.filter((event) => event.event === "state").map((event) => (event as { cause: string }).cause)).toEqual(["start", "restart"]);
  expect(textOf(seen.events)).toBe("after the restart");
  await fake.fire("session_start", { reason: "startup" });
});

test("a session another process takes over is followed there", async () => {
  const other = boundedQueue<unknown>(8, () => ({}));
  const state = { ...ok(await outside.list()).threads[0], thread_id: id, phase: "mid_turn", turn_id: "77", waiting: [] } as unknown as Info;
  const elsewhere = await listen(store.dir, async (type, data) => {
    if (type !== "follow" || data.thread_id !== id) throw new Error("no");
    return new Stream(state, other, other.stop);
  });
  try {
    const seen = reader();
    const following = outside.follow({ thread: id }, seen.show);
    await until(() => seen.events.length > 0);
    // What waits there comes with the first answer, and is shown after the state.
    other.push({ event: "text", delta: "over " });
    await store.write((tx) => tx.run("UPDATE sessions SET socket = ?, secret = ? WHERE id = ?", elsewhere.socket, elsewhere.secret, id));
    await until(() => seen.events.length > 2);
    expect(seen.events[1]).toMatchObject({ event: "state", cause: "taken_over", turn_id: "77" });
    // What the first process does now is no longer the session's.
    await turn(() => delta("left behind"));
    other.push({ event: "text", delta: "here" });
    other.push({ event: "turn_end", turn_id: "77", outcome: "completed" });
    expect(ok(await following)).toMatchObject({ end: "turn_ended", turn_id: "77", reconnects: 1 });
    expect(textOf(seen.events)).toBe("over here");
  } finally {
    elsewhere.close();
  }
});

test("a session that went away without closing gets a while to come back, and is given up after it", async () => {
  const lost = boundedQueue<unknown>(8, () => ({}));
  const first = await listen(store.dir, async () => new Stream({ thread_id: id, phase: "idle", turn_id: "1", waiting: [] }, lost, lost.stop));
  let holder: typeof first | undefined = first;
  const ports = { find: async () => ({ thread_id: id, address: first, info: {} as Info }), holder: async () => holder, gapMs: 400, quietMs: 50, lookMs: 50 };
  const seen = reader();
  const gave = follow(ports, { thread: id, until_closed: true }, seen.show);
  await until(() => seen.events.length > 0);
  // The connection ends with no close told.
  lost.stop();
  first.close();
  const result = await gave;
  expect(errorOf(result)).toMatchObject({ code: "host_unavailable", thread_id: id });

  const again = boundedQueue<unknown>(8, () => ({}));
  const second = await listen(store.dir, async () => new Stream({ thread_id: id, phase: "idle", turn_id: "2", waiting: [] }, again, again.stop));
  const thirdQueue = boundedQueue<unknown>(8, () => ({}));
  const third = await listen(store.dir, async () => new Stream({ thread_id: id, phase: "idle", turn_id: "3", waiting: [] }, thirdQueue, thirdQueue.stop));
  holder = second;
  const back = reader();
  const going = follow({ ...ports, find: async () => ({ thread_id: id, address: second, info: {} as Info }) }, { thread: id, until_closed: true }, back.show);
  await until(() => back.events.length > 0);
  holder = undefined;
  again.stop();
  second.close();
  setTimeout(() => (holder = third), 150);
  await until(() => back.events.length > 1);
  expect(back.events[1]).toMatchObject({ event: "state", cause: "restart", turn_id: "3" });
  holder = undefined;
  third.close();
  setTimeout(() => thirdQueue.stop(), 10);
  expect(errorOf(await going)).toMatchObject({ code: "host_unavailable" });

  // A turn that was followed and is gone when the session is back ended while the reader was away.
  const busy = boundedQueue<unknown>(8, () => ({}));
  const fourth = await listen(store.dir, async () => new Stream({ thread_id: id, phase: "mid_turn", turn_id: "4", waiting: [] }, busy, busy.stop));
  const idleQueue = boundedQueue<unknown>(8, () => ({}));
  const fifth = await listen(store.dir, async () => new Stream({ thread_id: id, phase: "idle", turn_id: "4", waiting: [] }, idleQueue, idleQueue.stop));
  holder = fourth;
  const gap = reader();
  const ending = follow({ ...ports, find: async () => ({ thread_id: id, address: fourth, info: {} as Info }) }, { thread: id }, gap.show);
  await until(() => gap.events.length > 0);
  holder = fifth;
  busy.stop();
  expect(ok(await ending)).toMatchObject({ end: "turn_ended", turn_id: "4", outcome: "unknown", reconnects: 1 });
  for (const server of [fourth, fifth]) server.close();

  // A reload may take longer than another process needs to take a closed session up.
  const reloading = boundedQueue<unknown>(8, () => ({}));
  const sixth = await listen(store.dir, async () => new Stream({ thread_id: id, phase: "idle", turn_id: "6", waiting: [] }, reloading, reloading.stop));
  const reloaded = boundedQueue<unknown>(8, () => ({}));
  const seventh = await listen(store.dir, async () => new Stream({ thread_id: id, phase: "idle", turn_id: "7", waiting: [] }, reloaded, reloaded.stop));
  holder = sixth;
  const slow = reader();
  const reloads = follow({ ...ports, gapMs: 3000, find: async () => ({ thread_id: id, address: sixth, info: {} as Info }) }, { thread: id, until_closed: true }, slow.show);
  await until(() => slow.events.length > 0);
  holder = undefined;
  reloading.push({ event: "closed", reason: "reload" });
  reloading.end();
  setTimeout(() => (holder = seventh), 700);
  await until(() => slow.events.length > 2);
  expect(slow.events[2]).toMatchObject({ event: "state", cause: "restart", turn_id: "7" });
  holder = undefined;
  reloaded.push({ event: "closed", reason: "quit" });
  reloaded.end();
  expect(ok(await reloads)).toMatchObject({ end: "closed", reconnects: 1 });
  for (const server of [sixth, seventh]) server.close();
});

test("closed, foreign and far sessions are refused as thread_read refuses them, and nothing is followed", async () => {
  const agentDir = join(fake.home, ".numaru", "agent");
  saveSession(agentDir, "saved", { cwd: fake.home, name: "Saved" });
  expect(errorOf(await outside.follow({ thread: "saved" }, () => {}))).toMatchObject({ code: "not_resumable", thread_id: "saved" });
  const far = saveSession(agentDir, "far", { cwd: "/elsewhere" });
  expect(errorOf(await outside.follow({ thread: far }, () => {}))).toMatchObject({ code: "scope_denied" });
  expect(errorOf(await outside.read({ thread: far }))).toMatchObject({ code: "scope_denied" });
  expect(errorOf(await outside.follow({ thread: join(fake.home, "nothing.jsonl") }, () => {}))).toMatchObject({ code: "not_found" });
  expect(errorOf(await outside.follow({ thread: "nobody" }, () => {}))).toMatchObject({ code: "not_found" });
  // A row whose socket another session answers is no open session of that id.
  const [row] = await store.read((tx) => tx.all("SELECT * FROM sessions WHERE id = ?", id));
  await store.write((tx) => tx.run("INSERT INTO sessions (id, holder, socket, secret, pid, surface, cwd, file, opened_at) VALUES ('ghost', 'h', ?, ?, ?, 'program', ?, NULL, 1)", row!.socket!, row!.secret!, process.pid, fake.home));
  expect(errorOf(await outside.follow({ thread: "ghost" }, () => {}))).toMatchObject({ code: "not_resumable" });
  await expect(request({ socket: String(row!.socket), secret: String(row!.secret) }, "follow", { thread_id: "ghost" })).rejects.toThrow("not_this_session");
});

test("a slow reader never holds up the session: at most 1024 events wait for it, the oldest go, and it is told once", async () => {
  const [row] = await store.read((tx) => tx.all("SELECT socket, secret FROM sessions WHERE id = ?", id));
  const raw = createConnection(String(row!.socket));
  const lines: Record<string, unknown>[] = [];
  let rest = "";
  raw.on("data", (chunk) => {
    const parts = (rest + String(chunk)).split("\n");
    rest = parts.pop()!;
    for (const part of parts) lines.push(JSON.parse(part) as Record<string, unknown>);
  });
  raw.write(`${JSON.stringify({ secret: row!.secret, type: "follow", data: { thread_id: id } })}\n`);
  await until(() => lines.length > 0);
  raw.pause();
  const total = 20_000;
  const began = performance.now();
  fake.idle = false;
  await fake.fire("agent_start", {});
  for (let at = 0; at < total; at++) await delta(`${String(at).padStart(6, "0")} ${"x".repeat(100)}\n`);
  await fake.fire("agent_end", { messages: [{ role: "assistant", stopReason: "stop" }] });
  fake.idle = true;
  await fake.fire("agent_settled", { aborted: false });
  expect(performance.now() - began).toBeLessThan(5000);
  raw.resume();
  await until(() => lines.some((line) => (line.event as { event: string } | undefined)?.event === "turn_end"));
  raw.destroy();
  const events = lines.slice(1).map((line) => line.event as { event: string; delta?: string; dropped?: number });
  const notices = events.filter(({ event }) => event === "overflow");
  expect(notices).toHaveLength(1);
  const texts = events.filter(({ event }) => event === "text");
  const after = events.slice(events.indexOf(notices[0]!) + 1);
  // Everything the reader gets after the notice waited in the queue.
  expect(after.length).toBeLessThanOrEqual(1024);
  expect(texts.length + notices[0]!.dropped!).toBe(total);
  expect(texts.at(-1)!.delta).toStartWith(String(total - 1).padStart(6, "0"));
  const numbers = texts.map(({ delta }) => Number(delta!.slice(0, 6)));
  expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
});

test("a long piece of text reaches the reader whole, in events of a bounded size", async () => {
  const seen = reader();
  const following = outside.follow({ thread: id }, seen.show);
  await until(() => seen.events.length > 0);
  const long = `${"word ".repeat(400_000)}end`;
  await turn(() => delta(long));
  ok(await following);
  const texts = seen.events.flatMap((event) => (event.event === "text" ? [event.delta] : []));
  expect(texts.join("")).toBe(long);
  expect(Math.max(...texts.map((piece) => piece.length))).toBeLessThanOrEqual(4096);
});

test("a reader that is gone frees its place, and more than 16 at once are refused", async () => {
  const [row] = await store.read((tx) => tx.all("SELECT socket, secret FROM sessions WHERE id = ?", id));
  const open = (): Promise<{ socket: ReturnType<typeof createConnection>; first: Record<string, unknown> }> =>
    new Promise((done) => {
      const socket = createConnection(String(row!.socket));
      socket.once("data", (chunk) => done({ socket, first: JSON.parse(String(chunk).split("\n")[0]!) as Record<string, unknown> }));
      socket.write(`${JSON.stringify({ secret: row!.secret, type: "follow", data: { thread_id: id } })}\n`);
    });
  const readers = [];
  for (let at = 0; at < 16; at++) readers.push(await open());
  expect(readers.every(({ first }) => first.ok === true && first.stream === true)).toBe(true);
  expect(errorOf(await outside.follow({ thread: id }, () => {}))).toMatchObject({ code: "overloaded" });
  readers.pop()!.socket.destroy();
  await until(async () => {
    const one = reader();
    const followed = outside.follow({ thread: id, wait_ms: 50 }, one.show);
    return (await followed).kind === "ok" && one.events.length === 1;
  });
  for (const { socket } of readers) socket.destroy();
});

test("nmr thread follow prints until the turn ends, and ends with the codes of a wait", async () => {
  const root = join(fake.home, ".numaru");
  const lines: string[] = [];
  const [log, write] = [console.log, process.stdout.write];
  console.log = (line: string) => void lines.push(line);
  process.stdout.write = ((chunk: string) => (lines.push(...chunk.split("\n").filter(Boolean)), true)) as typeof process.stdout.write;
  const run = async (...args: string[]) => {
    lines.length = 0;
    process.exitCode = 0;
    const previous = process.cwd();
    process.chdir(fake.home);
    try {
      await main(args, root);
    } finally {
      process.chdir(previous);
    }
    const code = process.exitCode;
    process.exitCode = 0;
    return { code, lines: [...lines] };
  };
  try {
    const followed = run("follow", id, "--json");
    await until(() => lines.length > 0);
    await turn(() => delta("hello there"));
    const done = await followed;
    expect(done.code).toBe(0);
    expect(done.lines.map((line) => (JSON.parse(line) as { event?: string; kind?: string }).event ?? "result")).toEqual(["state", "turn_start", "text", "text", "turn_end", "result"]);
    expect(JSON.parse(done.lines.at(-1)!)).toMatchObject({ kind: "ok", end: "turn_ended", outcome: "completed" });

    const human = run("follow", id);
    await until(() => lines.length > 0);
    await turn(async () => {
      await delta("words");
      await fake.fire("tool_execution_start", { toolCallId: "c2", toolName: "read", args: { path: "a.txt" } });
    });
    const shown = await human;
    expect(shown.code).toBe(0);
    expect(shown.lines.slice(1)).toEqual([expect.stringMatching(/^\[turn \d+\]$/), "words", "[tool] read a.txt", expect.stringMatching(/^\[turn \d+ completed\]$/), expect.stringMatching(/^The turn \d+ ended: completed\.$/)]);

    expect((await run("follow", id, "--json", "--wait-ms", "200")).code).toBe(124);
    setTimeout(() => process.emit("SIGINT"), 300);
    const stopped = await run("follow", id, "--json");
    expect([stopped.code, JSON.parse(stopped.lines.at(-1)!).end]).toEqual([130, "cancelled"]);
    expect(ok(await outside.list()).threads).toHaveLength(1);
    expect((await run("follow", "nobody", "--json")).code).toBe(1);
    expect((await run("follow", "--json")).code).toBe(2);
  } finally {
    console.log = log;
    process.stdout.write = write;
  }
});

test("the queue has one reader, keeps the newest and tells of each run of losses once", async () => {
  const queue = boundedQueue<number | string>(3, (dropped) => `lost ${dropped}`);
  for (const value of [1, 2, 3, 4, 5]) queue.push(value);
  const first = queue[Symbol.asyncIterator]();
  expect((await first.next()).value).toBe("lost 2");
  const second = queue[Symbol.asyncIterator]();
  await expect(second.next()).rejects.toThrow("one reader");
  expect((await first.next()).value).toBe(3);
  for (const value of [6, 7, 8, 9]) queue.push(value);
  queue.end();
  queue.push(10);
  const rest = [];
  for (let next = await first.next(); !next.done; next = await first.next()) rest.push(next.value);
  expect(rest).toEqual(["lost 3", 7, 8, 9]);
});

test("streamed text is masked without cutting a secret in two, and goes out at once where it can", () => {
  const key = `sk-ant-${"a".repeat(30)}`;
  for (const pieces of [
    ["key ", "sk-", "ant-", "a".repeat(30), " end"],
    ["Authorization: Bearer", " ", "t".repeat(30), "\n"],
    ["-----BEGIN RSA PRIVATE ", "KEY-----\nabc def\n", "-----END RSA PRIVATE KEY-----", " after"],
    ["see https://", "user:hunter2", "@host/ ok"],
    ["see https://유저", ":hunter2@host/ ok"],
  ]) {
    const masker = streamMasker();
    const out = pieces.map((piece) => masker.push(piece)).join("") + masker.flush();
    expect(out).not.toMatch(/a{30}|t{30}|abc def|hunter2/);
    expect(out).toContain("[masked:");
  }
  const masker = streamMasker();
  expect(masker.push(`one two ${key.slice(0, 10)}`)).toBe("one two ");
  // A letter beyond ASCII ends a secret as a space does.
  expect(masker.push("가나")).toBe(`${key.slice(0, 10)}가나`);
  expect(masker.push(" 마바 ")).toBe(" 마바 ");
  expect(masker.push(`${key}다`)).toBe("[masked:provider-key]다");
  expect(safeCut("call Bearer ")).toBe(5);
  expect(briefArgs({ command: `echo ${key}\n${"y".repeat(400)}` })).toMatch(/^echo \[masked:provider-key\] y+…$/);
  expect([...briefArgs({ command: "z".repeat(400) })]).toHaveLength(200);
  expect(briefArgs({ other: 1 })).toBe('{"other":1}');
});
