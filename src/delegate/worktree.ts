import { execFileSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  ensurePrivateDir,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";

export interface Worktree {
  path: string;
  branch: string;
}
const owned = new Map<
  string,
  { cwd: string; gitdir: string; pointer: string; branch: string }
>();

export function git(cwd: string, args: string[], input?: string): string {
  try {
    return execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
      {
        cwd,
        encoding: "utf8",
        input,
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 30000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    throw new Error(`${failure.stdout ?? ""}${failure.stderr ?? ""}`, {
      cause: error,
    });
  }
}

export function createWorktree(
  cwd: string,
  configRoot: string,
  id: string,
): Worktree {
  if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new Error("Invalid task id.");
  const root = realpathSync(git(cwd, ["rev-parse", "--show-toplevel"]).trim());
  const slug =
    basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .slice(0, 48) || "repo";
  const key = `${slug}-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`;
  const parent = ensurePrivateDir(
    join(ensurePrivateDir(join(configRoot, "worktrees")), key),
  );
  const worktree = {
    path: join(realpathSync(parent), `task-${id}`),
    branch: `numaru/task-${id}`,
  };
  git(root, ["worktree", "add", "-b", worktree.branch, worktree.path, "HEAD"]);
  ensurePrivateDir(worktree.path);
  const pointer = readFileSync(join(worktree.path, ".git"), "utf8");
  const gitdir = realpathSync(
    git(worktree.path, ["rev-parse", "--absolute-git-dir"]).trim(),
  );
  owned.set(worktree.path, {
    cwd: root,
    gitdir,
    pointer,
    branch: worktree.branch,
  });
  writePrivateFile(
    join(
      ensurePrivateDir(join(configRoot, "task-worktree-records")),
      `${id}.json`,
    ),
    JSON.stringify({ ...owned.get(worktree.path), path: worktree.path }),
  );
  return worktree;
}

export function restoreWorktree(
  cwd: string,
  configRoot: string,
  id: string,
  worktree: Worktree,
): void {
  if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new Error("Invalid task id.");
  const saved = readJsonFile(
    join(configRoot, "task-worktree-records", `${id}.json`),
  ) as
    | {
        cwd?: string;
        gitdir?: string;
        pointer?: string;
        branch?: string;
        path?: string;
      }
    | undefined;
  if (
    !saved ||
    saved.cwd !== realpathSync(cwd) ||
    saved.path !== worktree.path ||
    saved.branch !== worktree.branch ||
    typeof saved.gitdir !== "string" ||
    typeof saved.pointer !== "string"
  )
    throw new Error("Task worktree ownership cannot be verified.");
  owned.set(worktree.path, {
    cwd: saved.cwd,
    gitdir: saved.gitdir,
    pointer: saved.pointer,
    branch: saved.branch,
  });
  verify(cwd, worktree);
}

function verify(cwd: string, worktree: Worktree) {
  const expected = owned.get(worktree.path);
  const pointer = join(worktree.path, ".git");
  if (
    !expected ||
    expected.cwd !== realpathSync(cwd) ||
    expected.branch !== worktree.branch ||
    !lstatSync(worktree.path).isDirectory() ||
    realpathSync(dirname(worktree.path)) !== dirname(worktree.path) ||
    !lstatSync(pointer).isFile() ||
    readFileSync(pointer, "utf8") !== expected.pointer
  )
    throw new Error(
      "Task worktree identity changed or is not owned by this process.",
    );
  return expected;
}

export function removeWorktree(cwd: string, worktree: Worktree): void {
  verify(cwd, worktree);
  git(cwd, ["worktree", "remove", worktree.path]);
  owned.delete(worktree.path);
}

export interface MergeResult {
  text: string;
  /** Submodules whose new commits or edits a patch cannot carry into the parent. */
  omittedSubmodules?: string[];
  /** The task folder, which stays: ignored outputs and what was left out are still there. */
  retainedDir: string;
}

/** A clean parent is the merge boundary; a conflict restores that exact state. */
export function mergeWorktree(
  cwd: string,
  worktree: Worktree,
  mode: "patch" | "branch",
): MergeResult {
  let omitted: string[] = [];
  let empty = false;
  const expected = verify(cwd, worktree);
  const taskGit = (args: string[]) =>
    git(cwd, [
      `--git-dir=${expected.gitdir}`,
      `--work-tree=${worktree.path}`,
      ...args,
    ]);
  const base = git(cwd, ["merge-base", "HEAD", worktree.branch]).trim();
  const dirty = git(cwd, ["status", "--porcelain"]);
  if (dirty !== "")
    throw new Error("The parent worktree must be clean before merging a task.");
  try {
    if (mode === "patch") {
      taskGit(["add", "-A"]);
      // git apply drops a submodule line without a word, so these are named and kept out of the patch.
      const moved: string[] = [];
      const raw = taskGit(["diff", "--cached", "--raw", "--no-renames", "-z", base]).split("\0");
      for (let at = 0; at + 1 < raw.length; at += 2) {
        const [oldMode, newMode] = (raw[at] ?? "").slice(1).split(" ");
        if (oldMode === "160000" || newMode === "160000") moved.push(raw[at + 1] ?? "");
      }
      const edited = taskGit(["status", "--porcelain=v2", "-z", "--ignore-submodules=none"])
        .split("\0")
        .filter((line) => /^[12] \S+ S(?!\.\.\.)/.test(line))
        .map((line) => line.split(" ").slice(line.startsWith("2") ? 9 : 8).join(" "));
      omitted = [...new Set([...moved, ...edited].filter(Boolean))].sort();
      const added = taskGit([
        "diff",
        "--cached",
        "--name-only",
        "--diff-filter=A",
        "-z",
        base,
      ])
        .split("\0")
        .filter(Boolean);
      if (added.some((path) => existsSync(join(cwd, path))))
        throw new Error(
          "An incoming path already exists in the parent worktree.",
        );
      const diff = taskGit([
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--cached",
        "--binary",
        base,
        ...(omitted.length > 0 ? ["--", ".", ...omitted.map((path) => `:(exclude,literal)${path}`)] : []),
      ]);
      empty = diff === "";
      if (!empty) {
        try {
          git(cwd, ["apply", "--whitespace=nowarn", "-"], diff);
        } catch (error) {
          throw new Error(`Patch conflict: ${String(error)}`, { cause: error });
        }
        try {
          git(cwd, ["apply", "--check", "--reverse", "--whitespace=nowarn", "-"], diff);
        } catch (error) {
          throw new Error(`git took the patch of the task, but its changes are not here. The work is in ${worktree.path}.`, { cause: error });
        }
      }
    } else {
      if (taskGit(["status", "--porcelain"]) !== "")
        throw new Error(
          "Commit the task worktree changes before merging its branch.",
        );
      const added = git(cwd, [
        "diff",
        "--name-only",
        "--diff-filter=A",
        "-z",
        base,
        worktree.branch,
      ])
        .split("\0")
        .filter(Boolean);
      if (added.some((path) => existsSync(join(cwd, path))))
        throw new Error(
          "An incoming path already exists in the parent worktree.",
        );
      git(cwd, [
        "merge",
        "--no-edit",
        "--no-overwrite-ignore",
        worktree.branch,
      ]);
    }
  } catch (error) {
    if (mode === "branch") {
      try {
        git(cwd, ["merge", "--abort"]);
      } catch {
        /* No merge state, or concurrent edits need manual resolution. */
      }
    }
    throw error;
  }
  const left =
    omitted.length === 0
      ? ""
      : ` Not carried back: the work in submodule ${omitted.join(", ")}; take it over from there inside the submodule.`;
  return {
    text: `${empty ? "The task changed nothing that a patch could carry." : `Merged task by ${mode}.`}${left} The task folder stays at ${worktree.path}.`,
    ...(omitted.length > 0 ? { omittedSubmodules: omitted } : {}),
    retainedDir: worktree.path,
  };
}
