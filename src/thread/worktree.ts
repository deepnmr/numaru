// A git worktree of its own for a new session: a new branch at a commit, in a folder numaru keeps for that. A refusal
// leaves nothing behind, and each says why in details.reason.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Refusal, type Code } from "./errors.ts";

export interface WorktreeRequest {
  branch?: string | undefined;
  base?: string | undefined;
}
export interface ThreadWorktree {
  path: string;
  branch: string;
  /** The commit the branch starts at. */
  base: string;
  repository: string;
}

const gitMs = 60_000;
interface Ran {
  ok: boolean;
  out: string;
  err: string;
  missing?: true;
}
// Hooks and file monitors of the repository are its own programs; making a folder for a session must not run them.
const git = (cwd: string, args: readonly string[]): Promise<Ran> =>
  new Promise((done) =>
    execFile("git", ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, timeout: gitMs, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, out, err) =>
      done({ ok: error === null, out: String(out), err: String(err), ...((error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? { missing: true as const } : {}) }),
    ),
  );

const reasons: Record<string, [Code, string]> = {
  not_a_git_repo: ["invalid_arguments", "Give a folder inside a git repository as cwd, or leave worktree out to start in that folder."],
  invalid_branch: ["invalid_arguments", "Give a valid git branch name as worktree.branch."],
  base_not_found: ["invalid_arguments", "Give an existing commit, branch or tag as worktree.base, or leave it out to start at HEAD."],
  branch_exists: ["name_conflict", "Give a new branch name as worktree.branch, or leave it out to get one."],
  worktree_path_exists: ["name_conflict", "A folder is already where the worktree would go; give another worktree.branch."],
  no_space: ["unsupported", "Free disk space, then try again; nothing was made."],
  permission_denied: ["scope_denied", "numaru cannot write there; fix the permissions of the folder, then try again."],
  git_unavailable: ["unsupported", "Install git, or leave worktree out."],
  git_failed: ["internal_error", "Read stderr in the details; nothing was made."],
};
function refuse(reason: keyof typeof reasons, message: string, details: Record<string, unknown> = {}): never {
  const [code, action] = reasons[reason]!;
  throw new Refusal(code, message, { reason, ...details }, action);
}
const failedBy = (ran: Ran): keyof typeof reasons => (ran.missing ? "git_unavailable" : /no space left/i.test(ran.err) ? "no_space" : /permission denied/i.test(ran.err) ? "permission_denied" : "git_failed");

export const generatedBranch = (now = new Date()): string => `numaru/thread-${now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}-${randomBytes(2).toString("hex")}`;

export async function makeWorktree(folder: string, root: string, request: WorktreeRequest): Promise<ThreadWorktree> {
  const top = await git(folder, ["rev-parse", "--show-toplevel"]);
  if (top.missing) refuse("git_unavailable", "git is not installed here.");
  if (!top.ok) refuse("not_a_git_repo", `${folder} is in no git repository.`, { path: folder });
  const repository = top.out.trim();
  const branch = request.branch ?? generatedBranch();
  if (branch.startsWith("-") || !(await git(repository, ["check-ref-format", "--branch", branch])).ok) refuse("invalid_branch", `${branch} is no valid branch name.`, { branch });
  const base = request.base ?? "HEAD";
  const commit = base.startsWith("-") ? undefined : await git(repository, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
  if (!commit?.ok) refuse("base_not_found", `${base} names no commit in ${repository}.`, { base, repository });
  if ((await git(repository, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).ok) refuse("branch_exists", `Branch ${branch} already exists in ${repository}.`, { branch, repository });
  const key = `${basename(repository)}-${createHash("sha256").update(repository).digest("hex").slice(0, 8)}`;
  const path = join(root, key, branch.replaceAll("/", "-"));
  if (existsSync(path)) refuse("worktree_path_exists", `${path} already exists.`, { path, branch });
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  } catch (error) {
    refuse((error as NodeJS.ErrnoException).code === "ENOSPC" ? "no_space" : "permission_denied", `The folder ${dirname(path)} cannot be made.`, { path });
  }
  const added = await git(repository, ["worktree", "add", "-b", branch, path, commit.out.trim()]);
  if (!added.ok) {
    await removeWorktree({ path, branch, repository });
    refuse(failedBy(added), `git did not make the worktree: ${added.err.trim().slice(-500)}`, { path, branch, stderr: added.err.trim().slice(-2000) });
  }
  return { path, branch, base: commit.out.trim(), repository };
}

/** Undoes a worktree whose session did not start: its folder and its branch, which hold no work yet. */
export async function removeWorktree({ path, branch, repository }: Pick<ThreadWorktree, "path" | "branch" | "repository">): Promise<void> {
  if (existsSync(path) && statSync(path).isDirectory()) await git(repository, ["worktree", "remove", "--force", path]);
  await git(repository, ["worktree", "prune"]);
  await git(repository, ["branch", "-D", branch]);
}
