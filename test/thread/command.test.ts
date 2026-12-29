// /threads in a terminal: the person picks another session and writes to it, stops it, closes or archives it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { openStore, type Store } from "../../src/thread/db.ts";
import { listen, type Info } from "../../src/thread/endpoint.ts";
import { thread } from "../../src/thread/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
let store: Store;
let peer: { close(): void };
let asked: { type: string; data: Record<string, unknown> }[];
let closing: Record<string, unknown>;
const peerInfo = (): Info => ({
  thread_id: "peer-1",
  name: "night helper",
  cwd: fake.home,
  file: null,
  surface: "hosted",
  phase: "mid_turn",
  turn_id: "7",
  model: null,
  thinking: "off",
  user_is_writing: false,
  waiting: [],
});
const until = async (done: () => unknown): Promise<void> => {
  for (let at = 0; at < 200; at++) {
    if (await done()) return;
    await new Promise((next) => setTimeout(next, 20));
  }
  throw new Error("It did not happen.");
};
beforeEach(async () => {
  fake = createFake(waiting, thread);
  fake.mode = "tui";
  fake.hasUI = true;
  asked = [];
  closing = { closed: true, reason: "closed", dropped: [] };
  store = openStore(join(fake.home, ".numaru", "agent"));
  await fake.fire("session_start", { reason: "startup" });
  const open = await listen(store.dir, async (type, data) => {
    asked.push({ type, data });
    if (type === "info") return peerInfo();
    if (type === "interrupt") return { interrupted: true, background: [{ id: "job-1", title: "sleep", kind: "job" }] };
    if (type === "close") return data.force ? { closed: true, reason: "closed", dropped: ["m1"] } : closing;
    return null;
  });
  peer = open;
  await store.write((tx) => tx.run("INSERT INTO sessions (id, holder, socket, secret, pid, surface, cwd, opened_at) VALUES ('peer-1', 'h', ?, ?, ?, 'hosted', ?, ?)", open.socket, open.secret, process.pid, fake.home, Date.now()));
  await until(async () => (await store.read((tx) => tx.one("SELECT socket FROM sessions WHERE id = 'session-1'")))?.socket);
});
afterEach(async () => {
  peer.close();
  await fake.fire("session_shutdown", { reason: "quit" });
  store.close();
  fake.dispose();
});
/** Answers the pickers: the session whose label starts with the name, then the action. */
function choose(...answers: string[]): void {
  fake.answers.select = (_title, options) => {
    const wanted = answers.shift()!;
    return options.find((option) => option.startsWith(wanted));
  };
}
const actions = () => asked.map(({ type }) => type).filter((type) => type !== "info");

test("the person writes to another session; the own one is not offered", async () => {
  const offered: string[][] = [];
  fake.answers.select = (_title, options) => void offered.push([...options]);
  await fake.run("threads");
  expect(offered).toEqual([[`night helper  mid_turn  peer-1  ${fake.home}`]]);
  choose("night helper", "Write");
  fake.answers.input = "please stop at the next step";
  await fake.run("threads");
  expect(actions()).toEqual(["wake"]);
  expect(await store.read((tx) => tx.one("SELECT body, sender, actor FROM messages WHERE target = 'peer-1'"))).toMatchObject({ body: "please stop at the next step", sender: expect.stringMatching(/^cli:/) });
  expect(fake.notes.at(-1)!.message).toStartWith("Sent to night helper");
});

test("it stops a turn with its background work, and closes a session, asking first when that drops messages", async () => {
  choose("night helper", "Stop");
  await fake.run("threads");
  expect(fake.notes.at(-1)).toEqual({ message: "Stopped the turn of night helper and 1 background job(s).", type: "info" });
  closing = { closed: false, reason: "unread", pending: ["m1"] };
  choose("night helper", "Close", "Keep");
  await fake.run("threads");
  expect(asked.filter(({ type }) => type === "close").map(({ data }) => data.force)).toEqual([false]);
  choose("night helper", "Close", "Close it now");
  await fake.run("threads");
  expect(asked.filter(({ type }) => type === "close").map(({ data }) => data.force)).toEqual([false, false, true]);
  expect(fake.notes.at(-1)).toEqual({ message: "Closed night helper.", type: "info" });
});

test("without a screen it says how else, and words after it work by the skill", async () => {
  fake.hasUI = false;
  await fake.run("threads");
  expect(fake.notes.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("nmr thread list") });
  await fake.run("threads", "ask both helpers for their status");
  expect(fake.notes.at(-1)).toMatchObject({ type: "error", message: "The threads skill is unavailable." });
});
