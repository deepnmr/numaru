import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearFolders } from "../../src/team/folders.ts";

let cwd = "";
beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), "numaru-folders-")));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));
/** Makes a member's folder the way a team does and returns its record. */
const place = (path: string) => {
  const made = mkdirSync(join(cwd, path), { recursive: true });
  return { worktreePath: path, ...(made === undefined ? {} : { worktreeCreated: made }) };
};

test("without a record of who made a folder nothing is removed", () => {
  mkdirSync(join(cwd, "a"));
  expect(clearFolders(cwd, [place("a"), {}])).toEqual({ kept: [], failed: [] });
  expect(existsSync(join(cwd, "a"))).toBe(true);
});

test("a folder made for the member alone goes with its contents", () => {
  const member = place("a");
  writeFileSync(join(cwd, "a", "file"), "x");
  expect(clearFolders(cwd, [member])).toEqual({ kept: [], failed: [] });
  expect(readdirSync(cwd)).toEqual([]);
});

test("parents go after the folders of all members, the deepest first, and only when they are empty", () => {
  const members = [place("p/q/a"), place("p/q/b"), place("p/c")];
  // The later members found their parents there, so only the first one has them on record.
  expect(clearFolders(cwd, members)).toEqual({ kept: [], failed: [] });
  expect(readdirSync(cwd)).toEqual([]);
  const again = [place("p/q/a")];
  writeFileSync(join(cwd, "p", "note"), "x");
  clearFolders(cwd, again);
  expect(readdirSync(join(cwd, "p"))).toEqual(["note"]);
});

test("a file or a link in the place of a folder stays, and so does what the link leads to", () => {
  mkdirSync(join(cwd, "other", "b"), { recursive: true });
  writeFileSync(join(cwd, "other", "file"), "x");
  const members = [place("a"), place("p/b"), place("f")];
  for (const name of ["a", "p", "f"]) rmSync(join(cwd, name), { recursive: true });
  symlinkSync(join(cwd, "other"), join(cwd, "a"));
  symlinkSync(join(cwd, "other"), join(cwd, "p"));
  writeFileSync(join(cwd, "f"), "x");
  expect(clearFolders(cwd, members).kept).toEqual(["a", "p/b", "f"].map((path) => join(cwd, path)));
  expect(readdirSync(cwd).sort()).toEqual(["a", "f", "other", "p"]);
  expect(readdirSync(join(cwd, "other")).sort()).toEqual(["b", "file"]);
});

test("a record whose folders do not belong together removes nothing", () => {
  mkdirSync(join(cwd, "a"));
  mkdirSync(join(cwd, "b"));
  expect(clearFolders(cwd, [{ worktreePath: "a", worktreeCreated: join(cwd, "b") }]).kept).toEqual([join(cwd, "a")]);
  expect(readdirSync(cwd).sort()).toEqual(["a", "b"]);
});
