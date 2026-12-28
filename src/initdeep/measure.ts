// How far the AGENTS.md files of a repository have fallen behind. Everything here only reads.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { isRecord } from "../core/private-files.ts";

export const limits = {
  missingRatio: 0.5,
  folderFiles: 8,
  folderLines: 500,
  folderDepth: 3,
  commits: 30,
  touchedRatio: 0.15,
  churnRatio: 0.25,
  days: 90,
} as const;
const dayMs = 86_400_000;
export const snapshotPath = join(".numaru", "init-deep.json");

const sources = new Set(".ts .tsx .js .jsx .py .go .rs .java .kt .swift .rb .php .c .cpp .cs .scala .lua .ex .exs .zig .dart".split(" "));
const skipped = new Set("node_modules .git dist build vendor .next __pycache__ .venv target coverage third_party".split(" "));
/** What the skill itself writes must not count as change. */
const notOurs = ["--", ".", ":(exclude)AGENTS.md", ":(exclude,glob)**/AGENTS.md", ":(exclude).numaru/init-deep.json"];

export type Proposal =
  | { trigger: "coverage-gap"; missingRatio: number; candidates: number; covered: number }
  | { trigger: "commit-and-touch" | "loc-churn" | "snapshot-age"; commits: number; touchedRatio: number; churnRatio: number; days: number }
  | { trigger: "snapshot-invalid" };

interface Snapshot {
  commitSha: string;
  timestamp: number;
}

/** Output of git, or undefined when it failed. Programs named in the repository's settings are not started. */
export function git(cwd: string, ...args: string[]): Promise<string | undefined> {
  return new Promise((done) => {
    execFile(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
      { cwd, timeout: 5000, maxBuffer: 64 * 1024 * 1024, encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout) => done(error ? undefined : stdout),
    );
  });
}
const fields = (text = "") => text.split("\0").filter(Boolean);

export interface Repository {
  root: string;
  head: string;
  /** The same for every worktree of a repository. */
  id: string;
}
export async function repository(cwd: string): Promise<Repository | undefined> {
  const root = (await git(cwd, "rev-parse", "--show-toplevel"))?.trim();
  if (!root) return undefined;
  const [head, common] = await Promise.all([git(root, "rev-parse", "HEAD"), git(root, "rev-parse", "--git-common-dir")]);
  if (!head || !common) return undefined;
  const id = createHash("sha256").update(await realpath(resolve(root, common.trim()))).digest("hex");
  return { root, head: head.trim(), id };
}

async function linesOf(path: string): Promise<number> {
  try {
    // A tracked link may lead out of the project, and a tracked file may be gone.
    if (!(await lstat(path)).isFile()) return 0;
    let lines = 0;
    for (const byte of await readFile(path)) if (byte === 10) lines++;
    return lines;
  } catch {
    return 0;
  }
}

async function snapshotOf(root: string): Promise<Snapshot | "missing" | "invalid"> {
  let text: string;
  try {
    text = await readFile(join(root, snapshotPath), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid";
  }
  try {
    const value: unknown = JSON.parse(text);
    const count = (item: unknown) => typeof item === "number" && Number.isFinite(item) && item >= 0;
    if (!isRecord(value) || typeof value.commitSha !== "string" || !/^[0-9a-f]{7,64}$/i.test(value.commitSha)) return "invalid";
    if (!count(value.fileCount) || !count(value.loc) || !count(value.timestamp) || (value.mode !== "local" && value.mode !== "committed")) return "invalid";
    return { commitSha: value.commitSha, timestamp: value.timestamp as number };
  } catch {
    return "invalid";
  }
}

/** Folders with enough source to deserve a description, and how many of them have one at or above them. */
export async function coverage(root: string): Promise<{ candidates: number; covered: number }> {
  const total = { candidates: 0, covered: 0 };
  async function visit(folder: string, depth: number, described: boolean): Promise<void> {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    const here = described || entries.some((entry) => entry.name === "AGENTS.md");
    if (depth > 0) {
      const files = entries.filter((entry) => entry.isFile() && sources.has(extname(entry.name)));
      let enough = files.length >= limits.folderFiles;
      for (let index = 0, lines = 0; !enough && index < files.length; index++) {
        lines += (await linesOf(join(folder, files[index]!.name))) + 1;
        enough = lines >= limits.folderLines;
      }
      if (enough) {
        total.candidates++;
        if (here) total.covered++;
      }
    }
    if (depth === limits.folderDepth) return;
    for (const entry of entries) if (entry.isDirectory() && !skipped.has(entry.name)) await visit(join(folder, entry.name), depth + 1, here);
  }
  await visit(root, 0, false);
  return total;
}

/** Added and removed lines of `git diff --numstat -z`. After a rename the path is empty and two paths follow. */
export function countChurn(text: string): number {
  const records = text.split("\0");
  let churn = 0;
  for (let index = 0; index < records.length; index++) {
    const [added, removed, path] = records[index]!.split("\t");
    if (path === undefined) continue;
    if (path === "") index += 2;
    churn += (Number(added) || 0) + (Number(removed) || 0);
  }
  return churn;
}

export async function propose({ root }: Repository, now = Date.now()): Promise<Proposal | undefined> {
  const snapshot = await snapshotOf(root);
  if (snapshot === "missing") {
    const { candidates, covered } = await coverage(root);
    const missingRatio = candidates === 0 ? 0 : 1 - covered / candidates;
    return missingRatio >= limits.missingRatio ? { trigger: "coverage-gap", missingRatio, candidates, covered } : undefined;
  }
  if (snapshot === "invalid") return { trigger: "snapshot-invalid" };
  const since = snapshot.commitSha;
  if ((await git(root, "cat-file", "-t", since))?.trim() !== "commit") return { trigger: "snapshot-invalid" };
  const diff = (form: string) => git(root, "diff", "--no-ext-diff", "--no-textconv", form, "-z", "--find-renames", since, "HEAD", ...notOurs);
  const [count, names, numbers, tracked] = await Promise.all([git(root, "rev-list", "--count", `${since}..HEAD`), diff("--name-only"), diff("--numstat"), git(root, "ls-files", "-z")]);
  if (count === undefined || names === undefined || numbers === undefined || tracked === undefined) return undefined;
  const files = fields(tracked);
  const commits = Number(count);
  const touchedRatio = fields(names).length / Math.max(files.length, 1);
  const days = (now - snapshot.timestamp) / dayMs;
  let lines = 0;
  for (const file of files) if (sources.has(extname(file))) lines += await linesOf(join(root, file));
  const churnRatio = countChurn(numbers) / Math.max(lines, 1);
  const drift = { commits, touchedRatio, churnRatio, days };
  if (commits >= limits.commits && touchedRatio >= limits.touchedRatio) return { trigger: "commit-and-touch", ...drift };
  if (churnRatio >= limits.churnRatio) return { trigger: "loc-churn", ...drift };
  if (days >= limits.days) return { trigger: "snapshot-age", ...drift };
  return undefined;
}

const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
export function reasonOf(proposal: Proposal): string {
  switch (proposal.trigger) {
    case "coverage-gap":
      return `${proposal.candidates - proposal.covered} of ${proposal.candidates} larger source folders have no AGENTS.md at or above them`;
    case "snapshot-invalid":
      return `the record of the last run (${dirname(snapshotPath)}/init-deep.json) cannot be used`;
    case "commit-and-touch":
      return `${proposal.commits} commits have changed ${percent(proposal.touchedRatio)} of the files since the AGENTS.md files were written`;
    case "loc-churn":
      return `changed lines since the AGENTS.md files were written amount to ${percent(proposal.churnRatio)} of the source`;
    case "snapshot-age":
      return `the AGENTS.md files were written ${Math.floor(proposal.days)} days ago`;
  }
}
