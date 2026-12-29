import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectMark } from "../../src/ulw/mark.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function repository() {
  const dir = mkdtempSync(join(tmpdir(), "mark-test-"));
  made.push(dir);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd: dir, encoding: "utf8" });
  const put = (path: string, body: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  };
  git("init", "-q");
  return { dir, git, put };
}

test("the mark follows the content: edits and new files change it, a commit of the same content does not", async () => {
  const { dir, git, put } = repository();
  put("src/a.txt", "one");
  const unborn = await projectMark(dir);
  expect(unborn).toMatch(/^[0-9a-f]{40,64}$/);
  git("add", ".");
  git("commit", "-qm", "first");
  expect(await projectMark(dir)).toBe(unborn);
  put("src/a.txt", "two");
  const edited = await projectMark(dir);
  expect(edited).not.toBe(unborn);
  put("new.txt", "new");
  const added = await projectMark(dir);
  expect(added).not.toBe(edited);
  expect(await projectMark(join(dir, "src"))).toBe(added);
  git("add", ".");
  git("commit", "-qm", "second");
  expect(await projectMark(dir)).toBe(added);
  put("src/a.txt", "one");
  rmSync(join(dir, "new.txt"));
  expect(await projectMark(dir)).toBe(unborn);
});

test("an edit that leaves size and date alone is seen as long as git itself would look at the file", async () => {
  const { dir, git, put } = repository();
  git("config", "core.trustctime", "false");
  const at = Math.floor(Date.now() / 1000) - 100;
  const write = (body: string) => {
    put("a.txt", body);
    utimesSync(join(dir, "a.txt"), at, at);
  };
  write("one");
  git("add", ".");
  utimesSync(join(dir, ".git/index"), at, at);
  const before = await projectMark(dir);
  write("two");
  expect(await projectMark(dir)).not.toBe(before);
});

test("ignored files and the folders of the runs do not count, not even when they are in the index", async () => {
  const { dir, git, put } = repository();
  put(".gitignore", "build/\n");
  put("sub/.numaru/evidence/log.txt", "1");
  git("add", ".");
  git("commit", "-qm", "first");
  const before = await projectMark(dir);
  put("build/out.js", "x");
  put(".numaru/ulw-loop/s/goals.json", "{}");
  put("sub/.numaru/evidence/log.txt", "2");
  expect(await projectMark(dir)).toBe(before);
  git("add", ".");
  expect(await projectMark(dir)).toBe(before);
});

test("the repository is left as it was, and without one there is no mark", async () => {
  const { dir, git, put } = repository();
  put("a.txt", "one");
  git("add", ".");
  git("commit", "-qm", "first");
  put("a.txt", "changed");
  put("b.txt", "never seen by git");
  const state = () => [readFileSync(join(dir, ".git/index")).toString("hex"), git("count-objects", "-v"), git("status", "--porcelain")];
  const before = state();
  const left = () => readdirSync(tmpdir()).filter((name) => name.startsWith("numaru-mark-"));
  const temporary = left();
  await projectMark(dir);
  expect(state()).toEqual(before);
  expect(left()).toEqual(temporary);
  const plain = mkdtempSync(join(tmpdir(), "mark-test-"));
  made.push(plain);
  expect(await projectMark(plain)).toBeUndefined();
});

test("pathspec switches of the shell change neither whether there is a mark nor what it is", async () => {
  const { dir, put } = repository();
  put("a.txt", "one");
  put(".numaru/state.json", "{}");
  const plain = await projectMark(dir);
  expect(plain).toMatch(/^[0-9a-f]{40,64}$/);
  for (const name of ["GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS"]) {
    process.env[name] = "1";
    try {
      expect(await projectMark(dir)).toBe(plain);
    } finally {
      delete process.env[name];
    }
  }
});
