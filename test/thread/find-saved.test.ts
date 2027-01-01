// Looking for a saved session: what could not be read is never answered with "there is none", and copies are not guessed among.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createClient } from "../../src/thread/client.ts";
import { readFacts } from "../../src/thread/sessions.ts";
import { errorOf, ok, saveSession, world } from "./support.ts";

let w: ReturnType<typeof world>;
beforeEach(() => void (w = world()));
afterEach(() => w.end());
const read = (thread: string) => createClient({ agentDir: w.dir, cwd: () => w.dir, uid: 1, user: "tester", store: w.store }).read({ thread, all_scope: true });
/** Something that is there and that nobody can open, root included: a link to itself. */
const closedTo = (path: string) => symlinkSync(path, path);

test("without a folder of sessions, or with one that went away, a session is not found", async () => {
  expect(errorOf(await read("abc"))).toMatchObject({ code: "not_found" });
  mkdirSync(join(w.dir, "sessions"));
  symlinkSync(join(w.dir, "nowhere"), join(w.dir, "sessions", "--gone--"));
  writeFileSync(join(w.dir, "sessions", "--a-file"), "");
  expect(errorOf(await read("abc"))).toMatchObject({ code: "not_found" });
});

test("a folder that cannot be read is named, for an id, the start of one and a name", async () => {
  mkdirSync(join(w.dir, "sessions"));
  const path = join(w.dir, "sessions", "--work--");
  closedTo(path);
  for (const address of ["abc", "0190dddd", "old work"]) expect(errorOf(await read(address))).toMatchObject({ code: "unreadable", path });
  rmSync(join(w.dir, "sessions"), { recursive: true });
  writeFileSync(join(w.dir, "sessions"), "");
  expect(errorOf(await read("abc"))).toMatchObject({ code: "unreadable", path: join(w.dir, "sessions") });
});

test("a file that cannot be read is no proof that the session is missing, and does not hide one that was found", async () => {
  const path = saveSession(w.dir, "abc", { cwd: w.dir });
  saveSession(w.dir, "def", { cwd: w.dir, name: "old work" });
  rmSync(path);
  closedTo(path);
  for (const address of ["abc", "another name", path]) expect(errorOf(await read(address))).toMatchObject({ code: "unreadable", path });
  for (const address of ["def", "old work"]) expect(ok(await read(address)).thread_id).toBe("def");
});

test("a session saved in two files is ambiguous until one of them is named by its path", async () => {
  const first = saveSession(w.dir, "abc", { cwd: w.dir, name: "one" });
  const second = join(w.dir, "sessions", "--copy--", "2026-01-02T00-00-00-000Z_abc.jsonl");
  mkdirSync(dirname(second));
  copyFileSync(first, second);
  const { files, ...refused } = errorOf(await read("abc")) as { files: string[] };
  expect(refused).toMatchObject({ code: "ambiguous_target", candidates: [{ thread_id: "abc" }, { thread_id: "abc" }] });
  expect(files.toSorted()).toEqual([first, second].toSorted());
  expect(ok(await read(second))).toMatchObject({ thread_id: "abc", name: "one" });
});

test("the first line is read past a byte order mark and up to 1 MiB, and what follows it still counts", async () => {
  const file = saveSession(w.dir, "abc", { cwd: w.dir, name: "Long One" });
  const [header, ...rest] = readFileSync(file, "utf8").split("\n");
  /** Makes the first line this long, its end not counted. */
  const headed = (bytes: number) => {
    const long = { ...(JSON.parse(header!) as object), filler: "" };
    const line = JSON.stringify({ ...long, filler: "x".repeat(bytes - Buffer.byteLength(JSON.stringify(long))) });
    writeFileSync(file, [line, ...rest].join("\n"));
  };
  writeFileSync(file, `\uFEFF${[header, ...rest].join("\n")}`);
  expect(ok(await read("abc"))).toMatchObject({ name: "Long One" });
  headed(200 * 1024);
  expect(ok(await read("abc"))).toMatchObject({ name: "Long One" });
  headed(1024 * 1024);
  expect(ok(await read("abc")).thread_id).toBe("abc");
  headed(1024 * 1024 + 1);
  expect(readFacts(file)).toBeUndefined();
});
