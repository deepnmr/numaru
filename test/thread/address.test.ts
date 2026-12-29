import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { forTerminal, lineForTerminal } from "../../src/core/terminal-text.ts";
import { byStart, closest, isIdStart, resolve, workspaceOf, type Place } from "../../src/thread/address.ts";
import { findSaved, findSavedByStart, heldMessages, readFacts, readTranscript } from "../../src/thread/sessions.ts";
import { errorOf, ok, saveSession, world } from "./support.ts";

let w: ReturnType<typeof world>;
beforeEach(() => void (w = world()));
afterEach(() => w.end());
const place = (thread_id: string, name: string | null, cwd = w.dir): Place => ({ thread_id, name, title: null, cwd, updated_at: null, status: "live" });
const message = (id: string, parentId: string | null, role: string, text: string) => ({ type: "message", id, parentId, timestamp: `2026-01-01T00:00:0${id.length}.000Z`, message: { role, content: [{ type: "text", text }] } });

test("an id wins over names, and a name has to be the only one", () => {
  const places = [place("1", "Build  Fix"), place("2", "docs"), place("3", "DOCS"), place("docs-id", "1")];
  const here = { cwd: w.dir, all: false };
  expect(ok(resolve(places, "1", here)).place.thread_id).toBe("1");
  expect(ok(resolve(places, " build fix ", here)).place.thread_id).toBe("1");
  expect(errorOf(resolve(places, "docs", here))).toMatchObject({ code: "ambiguous_target", candidates: [{ thread_id: "2" }, { thread_id: "3" }] });
  expect(errorOf(resolve(places, "nothing", here))).toMatchObject({ code: "not_found" });
  expect(errorOf(resolve(places, " ", here))).toMatchObject({ code: "invalid_arguments" });
});

test("a workspace is one checkout with its folders; others need all_scope", () => {
  const repo = join(w.dir, "repo");
  const other = join(w.dir, "other");
  for (const dir of [join(repo, ".git"), join(repo, "src"), other]) mkdirSync(dir, { recursive: true });
  const places = [place("in", "in", join(repo, "src")), place("out", "out", other)];
  expect(ok(resolve(places, "in", { cwd: repo, all: false })).place.thread_id).toBe("in");
  expect(errorOf(resolve(places, "out", { cwd: repo, all: false }))).toMatchObject({ code: "scope_denied" });
  expect(ok(resolve(places, "out", { cwd: repo, all: true })).place.thread_id).toBe("out");
});

test("a worktree whose repository is gone is no workspace, and what is known of a folder is kept a minute", () => {
  const repo = join(w.dir, "repo");
  const live = join(w.dir, "live");
  const pruned = join(repo, "pruned");
  for (const dir of [join(repo, ".git", "worktrees", "live"), join(live, "src"), join(pruned, "src")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(live, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "live")}\n`);
  writeFileSync(join(pruned, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "pruned")}\n`);
  expect(workspaceOf(join(live, "src"))).toBe(live);
  expect(workspaceOf(join(pruned, "src"))).toBe(join(pruned, "src"));
  expect(workspaceOf(pruned)).toBe(pruned);
  const timed = join(w.dir, "timed", "sub");
  const crowded = join(w.dir, "crowded", "sub");
  for (const dir of [timed, crowded]) mkdirSync(dir, { recursive: true });
  const now = Date.now();
  try {
    setSystemTime(now);
    expect([workspaceOf(crowded), workspaceOf(timed)]).toEqual([crowded, timed]);
    for (const dir of [timed, crowded]) mkdirSync(join(dir, "..", ".git"));
    const others = Array.from({ length: 1023 }, (_, at) => join(w.dir, "many", String(at)));
    for (const dir of others) mkdirSync(dir, { recursive: true });
    expect(workspaceOf(timed)).toBe(timed);
    for (const dir of others) workspaceOf(dir);
    setSystemTime(now + 59_000);
    expect(workspaceOf(timed)).toBe(timed);
    expect(workspaceOf(crowded)).toBe(join(w.dir, "crowded"));
    setSystemTime(now + 61_000);
    expect(workspaceOf(timed)).toBe(join(w.dir, "timed"));
  } finally {
    setSystemTime();
  }
});

test("a close name is accepted only with a clear lead, a folder name never alone", () => {
  const places = [place("1", "payment refactoring"), place("2", "release notes"), place("3", "release note", join(w.dir, "webshop"))];
  expect(ok(closest(places, "payment refactor")).place.thread_id).toBe("1");
  expect(errorOf(closest(places, "release notes!"))).toMatchObject({ code: "ambiguous_target" });
  expect(errorOf(closest(places, "webshop"))).toMatchObject({ code: "not_found" });
  expect(errorOf(closest(places, "pa"))).toMatchObject({ code: "invalid_arguments" });
});

test("a saved session is found by id anywhere and by name in the workspace", () => {
  const file = saveSession(w.dir, "abc", { cwd: "/work/one", name: "Old Work", entries: [message("m1", null, "user", "please  look")] });
  saveSession(w.dir, "def", { cwd: "/work/two", name: "old work" });
  expect(readFacts(file)).toMatchObject({ id: "abc", cwd: "/work/one", name: "Old Work", opening: "please look", updated_at: "2026-01-01T00:00:02.000Z" });
  expect(findSaved(w.dir, "abc", []).map(({ id }) => id)).toEqual(["abc"]);
  expect(findSaved(w.dir, "old work", ["/work/one"]).map(({ id }) => id)).toEqual(["abc"]);
  expect(findSaved(w.dir, "old work", undefined).map(({ id }) => id).sort()).toEqual(["abc", "def"]);
  expect(findSaved(w.dir, "old work", undefined, true)).toEqual([]);
});

const contents = (part: { items: { content: string }[] }) => part.items.map(({ content }) => content);
/** A conversation of numbered messages. */
const talk = (count: number, words: (at: number) => string = String) => Array.from({ length: count }, (_, at) => message(`i${at + 1}`, at === 0 ? null : `i${at}`, "user", words(at + 1)));

test("reading follows the present branch, and goes on where a part ended while the session goes on", async () => {
  const entries = [
    message("a", null, "user", "one"),
    message("bb", "a", "assistant", "abandoned"),
    message("ccc", "a", "assistant", "two"),
    { type: "message", id: "dddd", parentId: "ccc", message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "x" } }] } },
    { type: "custom_message", id: "e", parentId: "dddd", customType: "layer:numaru:thread-delivery", content: "from elsewhere", details: { delivery_id: "m-1" } },
  ];
  const file = saveSession(w.dir, "abc", { cwd: "/w", entries });
  const all = ok(await readTranscript(file));
  expect(all.items.map(({ role, content }) => [role, content])).toEqual([
    ["user", "one"],
    ["assistant", "two"],
    ["assistant", '[calls read {"path":"x"}]'],
    ["system", "from elsewhere"],
  ]);
  expect(all.items.map(({ seq }) => seq)).toEqual(all.items.map(({ seq }) => seq).toSorted((a, b) => a - b));
  expect(all).toMatchObject({ truncated: false });
  expect(all.older_cursor).toBeUndefined();
  // Nothing new yet, and the same cursor works again later.
  expect(ok(await readTranscript(file, { cursor: all.next_cursor }))).toEqual({ kind: "ok", items: [], truncated: false, next_cursor: all.next_cursor! });
  const start = ok(await readTranscript(file, { from_start: true, max_bytes: 6 }));
  expect(contents(start)).toEqual(["one", "two"]);
  expect(start.truncated).toBe(true);
  saveSession(w.dir, "abc", { cwd: "/w", entries: [...entries, message("ffffff", "e", "user", "more")] });
  expect(contents(ok(await readTranscript(file, { cursor: all.next_cursor })))).toEqual(["more"]);
  expect(contents(ok(await readTranscript(file, { cursor: start.next_cursor })))).toEqual(['[calls read {"path":"x"}]', "from elsewhere", "more"]);
  // Rewound to before the cursor: first by a new branch, then by a file that is another one.
  saveSession(w.dir, "abc", { cwd: "/w", entries: [...entries, message("g", "a", "user", "other way")] });
  expect(errorOf(await readTranscript(file, { cursor: all.next_cursor }))).toMatchObject({ code: "cursor_stale" });
  saveSession(w.dir, "abc", { cwd: "/w", entries: entries.slice(0, 2) });
  expect(errorOf(await readTranscript(file, { cursor: all.next_cursor }))).toMatchObject({ code: "cursor_stale" });
  expect(errorOf(await readTranscript(file, { cursor: "zzz" }))).toMatchObject({ code: "cursor_invalid" });
  expect(errorOf(await readTranscript(file, { cursor: all.next_cursor, from_start: true }))).toMatchObject({ code: "invalid_arguments" });
  expect(ok(await readTranscript(join(w.dir, "none.jsonl"))).items).toEqual([]);
});

test("the latest part ends with the last message, whatever its size, and leads back to the first", async () => {
  const file = saveSession(w.dir, "abc", { cwd: "/w", entries: talk(50, (at) => (at === 50 ? "FINAL ANSWER" : `${at}:`.padEnd(5000, "x"))) });
  let part = ok(await readTranscript(file));
  expect(part.items.at(-1)!.content).toBe("FINAL ANSWER");
  expect(part.truncated).toBe(true);
  let seen = contents(part);
  while (part.older_cursor) {
    part = ok(await readTranscript(file, { cursor: part.older_cursor }));
    seen = [...contents(part), ...seen];
  }
  expect(seen.map((content) => content.split(":")[0])).toEqual([...Array.from({ length: 49 }, (_, at) => String(at + 1)), "FINAL ANSWER"]);
  expect(part.truncated).toBe(false);
  const cut = ok(await readTranscript(file, { limit: 2, max_bytes: 5 }));
  expect(contents(cut)).toEqual(["FINAL\n[cut: 12 bytes in all]"]);
});

test("a part has sixty messages unless asked for, two hundred at most", async () => {
  const file = saveSession(w.dir, "abc", { cwd: "/w", entries: talk(300) });
  const usual = ok(await readTranscript(file));
  expect([usual.items.length, usual.items[0]!.content, usual.truncated]).toEqual([60, "241", true]);
  const most = ok(await readTranscript(file, { limit: 500 }));
  expect([most.items.length, most.reduced]).toEqual([200, { limit: { requested: 500, used: 200 } }]);
  const first = ok(await readTranscript(file, { from_start: true, limit: 3 }));
  expect(contents(first)).toEqual(["1", "2", "3"]);
  expect(contents(ok(await readTranscript(file, { cursor: first.next_cursor, limit: 2 })))).toEqual(["4", "5"]);
});

test("lines longer than one look and letters of several bytes survive the way backward", async () => {
  const long = "가나다 ".repeat(30_000);
  const file = saveSession(w.dir, "abc", { cwd: "/w", entries: talk(3, (at) => `${at}${long}`) });
  const part = ok(await readTranscript(file, { max_bytes: 1024 * 1024 }));
  expect(contents(part)).toEqual([`1${long}`, `2${long}`, `3${long}`]);
});

test("the end of a large conversation is read without the rest of it", async () => {
  const picture = { type: "image", data: "A".repeat(300_000) };
  const entries = talk(40).map((entry) => ({ ...entry, message: { role: "user", content: [...entry.message.content, picture] } }));
  const file = saveSession(w.dir, "abc", { cwd: "/w", entries });
  const part = ok(await readTranscript(file));
  expect(part.items.length).toBeLessThan(6);
  expect(part.items.at(-1)!.content).toBe("40\n[image]");
  expect(part.truncated).toBe(true);
  expect(ok(await readTranscript(file, { cursor: part.older_cursor })).items.at(-1)!.content).toBe(`${40 - part.items.length}\n[image]`);
});

test("reading forward looks at one MiB at a time and keeps to the present branch", async () => {
  const picture = { type: "image", data: "A".repeat(1_500_000) };
  const entries = [
    message("m1", null, "user", "1"),
    message("m2", "m1", "assistant", "2"),
    message("b1", "m1", "assistant", "abandoned"),
    message("m3", "m2", "user", "3".padEnd(200_000, "x")),
    { ...message("big", "m3", "user", "picture"), message: { role: "user", content: [picture] } },
    ...Array.from({ length: 20 }, (_, at) => message(`n${at}`, at === 0 ? "big" : `n${at - 1}`, "assistant", `${at + 4}`.padEnd(200_000, "y"))),
    message("b2", "n19", "assistant", "abandoned too"),
    message("last", "n19", "user", "end"),
  ];
  const file = saveSession(w.dir, "abc", { cwd: "/w", entries });
  const handle = await open(file);
  const proto = Object.getPrototypeOf(handle) as { read: (...args: unknown[]) => Promise<{ bytesRead: number }> };
  await handle.close();
  const { read } = proto;
  let bytes = 0;
  proto.read = async function (this: unknown, ...args: unknown[]) {
    const done = await read.apply(this, args);
    bytes += done.bytesRead;
    return done;
  };
  try {
    const seen: string[] = [];
    let part = ok(await readTranscript(file, { from_start: true }));
    for (let calls = 1; ; calls++) {
      expect(bytes).toBeLessThanOrEqual(1024 * 1024 + 1);
      bytes = 0;
      seen.push(...contents(part).map((content) => content.slice(0, 20).replace(/[xy]+$/, "")));
      if (!part.truncated) break;
      expect(calls).toBeLessThan(100);
      part = ok(await readTranscript(file, { cursor: part.next_cursor }));
    }
    expect(seen).toEqual(["1", "2", "3", "[an entry of more th", ...Array.from({ length: 20 }, (_, at) => String(at + 4)), "end"]);
    appendFileSync(file, `${JSON.stringify(message("late", "m2", "user", "another way"))}\n`);
    expect(errorOf(await readTranscript(file, { cursor: part.next_cursor }))).toMatchObject({ code: "cursor_stale" });
  } finally {
    proto.read = read;
  }
});

test("the error that ended an answer is shown, but not all of it", async () => {
  const failed = { type: "message", id: "a", parentId: null, message: { role: "assistant", stopReason: "error", errorMessage: "e".repeat(9000), content: [{ type: "text", text: "half" }] } };
  const [item] = ok(await readTranscript(saveSession(w.dir, "abc", { cwd: "/w", entries: [failed] }))).items;
  expect(item!.content).toBe(`half\n[failed: ${"e".repeat(500)}]`);
});

test("the beginning of an id is enough when only one session has it", () => {
  const places = [place("0190aaaa-1111", "one"), place("0190aaaa-2222", "two"), place("0190bbbb-3333", "three"), place("0190cccc-4444", null, "/elsewhere")];
  const here = { cwd: w.dir, all: false };
  expect(ok(byStart(places, "0190bbbb", here)).place.thread_id).toBe("0190bbbb-3333");
  expect(errorOf(byStart(places, "0190aaaa", here))).toMatchObject({ code: "ambiguous_target" });
  expect(errorOf(byStart(places, "0190cccc", here))).toMatchObject({ code: "scope_denied" });
  expect(["0190bbb", "0190bbbb", "0190bbbb-33", "deadbeefs"].map(isIdStart)).toEqual([false, true, true, false]);
  saveSession(w.dir, "0190dddd-5555", { cwd: "/w" });
  expect(findSavedByStart(w.dir, "0190dddd").map(({ id }) => id)).toEqual(["0190dddd-5555"]);
});

test("nothing another session wrote can steer the terminal", () => {
  expect(forTerminal("a\u001b]2;HACK\u0007b\u001b[31mc\u001b[0m\n\td\u009b2Je\u202ef\r\ng\u0008")).toBe("abc\n\tdef\ng");
  // A sequence without an end must not hide what follows it.
  expect(forTerminal("x\u001b]2;open\nnext message")).toBe("x2;open\nnext message");
  expect(lineForTerminal(" two\n lines\u0007 ")).toBe("two lines");
});

test("a delivered message is recognised in the saved conversation, a quoted one is not", () => {
  const file = saveSession(w.dir, "abc", {
    cwd: "/w",
    entries: [
      { type: "custom_message", id: "1", customType: "layer:numaru:thread-delivery", content: "x", details: { delivery_id: "m-1" } },
      message("2", "1", "toolResult", "thread-delivery m-2"),
    ],
  });
  expect([...heldMessages(file, ["m-1", "m-2"])]).toEqual(["m-1"]);
  expect(heldMessages(undefined, ["m-1"]).size).toBe(0);
});
