// The git worktree a new session can start in: a new branch at a commit, every refusal typed, nothing left behind.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Refusal } from "../../src/thread/errors.ts";
import { makeWorktree } from "../../src/thread/worktree.ts";

let dir: string;
let repository: string;
let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-worktree-")));
  repository = join(dir, "repo");
  root = join(dir, "worktrees");
  mkdirSync(join(repository, "src"), { recursive: true });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repository, "README"), "one\n");
  git("add", "README");
  git("commit", "-q", "-m", "one");
  git("tag", "first");
  writeFileSync(join(repository, "README"), "two\n");
  git("commit", "-q", "-am", "two");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const refusal = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    if (error instanceof Refusal) return { code: error.failure.error.code, ...error.failure.error.details };
    throw error;
  }
  throw new Error("It was not refused.");
};

test("a worktree starts on a new branch at HEAD by default, from any folder of the repository", async () => {
  const made = await makeWorktree(join(repository, "src"), root, {});
  expect(made.branch).toMatch(/^numaru\/thread-\d{8}-\d{6}-[0-9a-f]{4}$/);
  expect(made).toMatchObject({ repository, base: git("rev-parse", "HEAD") });
  expect(made.path.startsWith(join(root, "repo-"))).toBe(true);
  expect(execFileSync("git", ["branch", "--show-current"], { cwd: made.path, encoding: "utf8" }).trim()).toBe(made.branch);
});

test("a branch and a base can be named; hooks of the repository do not run", async () => {
  const hook = join(repository, ".git", "hooks", "post-checkout");
  writeFileSync(hook, `#!/bin/sh\ntouch ${JSON.stringify(join(dir, "hook-ran"))}\n`);
  chmodSync(hook, 0o755);
  const made = await makeWorktree(repository, root, { branch: "feature/night", base: "first" });
  expect(made).toMatchObject({ branch: "feature/night", base: git("rev-parse", "first") });
  expect(made.path.endsWith("feature-night")).toBe(true);
  expect(existsSync(join(dir, "hook-ran"))).toBe(false);
});

test("every refusal says why and leaves nothing behind", async () => {
  const outside = join(dir, "plain");
  mkdirSync(outside);
  expect(await refusal(makeWorktree(outside, root, {}))).toMatchObject({ code: "invalid_arguments", reason: "not_a_git_repo" });
  expect(await refusal(makeWorktree(repository, root, { branch: "bad..name" }))).toMatchObject({ code: "invalid_arguments", reason: "invalid_branch" });
  expect(await refusal(makeWorktree(repository, root, { branch: "-x" }))).toMatchObject({ reason: "invalid_branch" });
  expect(await refusal(makeWorktree(repository, root, { base: "nowhere" }))).toMatchObject({ code: "invalid_arguments", reason: "base_not_found" });
  expect(await refusal(makeWorktree(repository, root, { branch: "main" }))).toMatchObject({ code: "name_conflict", reason: "branch_exists" });
  const first = await makeWorktree(repository, root, { branch: "one" });
  const taken = join(dirname(first.path), "x-y");
  mkdirSync(taken);
  expect(await refusal(makeWorktree(repository, root, { branch: "x/y" }))).toMatchObject({ code: "name_conflict", reason: "worktree_path_exists", path: taken });
  expect(git("branch", "--list", "x/y")).toBe("");
});
