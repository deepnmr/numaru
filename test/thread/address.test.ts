import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { closest, resolve, type Place } from "../../src/thread/address.ts";
import { findSaved, heldMessages, readFacts, readTranscript } from "../../src/thread/sessions.ts";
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

test("reading follows the present branch, in parts that can be continued while the session goes on", async () => {
  const entries = [
    message("a", null, "user", "one"),
    message("bb", "a", "assistant", "abandoned"),
    message("ccc", "a", "assistant", "two"),
    { type: "message", id: "dddd", parentId: "ccc", message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "x" } }] } },
    { type: "custom_message", id: "e", parentId: "dddd", customType: "layer:numaru:thread-delivery", content: "from elsewhere", details: { delivery_id: "m-1" } },
  ];
  const file = saveSession(w.dir, "abc", { cwd: "/w", entries });
  const all = ok(await readTranscript(file));
  expect(all.items).toEqual([
    { seq: 1, role: "user", content: "one" },
    { seq: 2, role: "assistant", content: "two" },
    { seq: 3, role: "assistant", content: '[calls read {"path":"x"}]' },
    { seq: 4, role: "system", content: "from elsewhere" },
  ]);
  expect(all.truncated).toBe(false);
  const part = ok(await readTranscript(file, { max_bytes: 6 }));
  expect(part.items.map(({ content }) => content)).toEqual(["one", "two"]);
  saveSession(w.dir, "abc", { cwd: "/w", entries: [...entries, message("ffffff", "e", "user", "more")] });
  expect(ok(await readTranscript(file, { cursor: part.next_cursor })).items.map(({ seq }) => seq)).toEqual([3, 4, 5]);
  saveSession(w.dir, "abc", { cwd: "/w", entries: entries.slice(0, 2) });
  expect(errorOf(await readTranscript(file, { cursor: part.next_cursor }))).toMatchObject({ code: "cursor_stale" });
  expect(errorOf(await readTranscript(file, { cursor: "zzz" }))).toMatchObject({ code: "cursor_invalid" });
  expect(ok(await readTranscript(join(w.dir, "none.jsonl"))).items).toEqual([]);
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
