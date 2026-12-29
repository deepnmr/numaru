import { execFile } from "node:child_process";
import { clean } from "./text.ts";
import type { Row } from "./sections.ts";

const timeoutMs = 5000;
export const maxDiffRows = 5000;
/** Files of a new folder whose text is shown. Each one costs a process. */
const maxNewFiles = 50;

export interface ChangedFile {
  /** The two letters of `git status`: in the index, in the folder. */
  state: string;
  path: string;
  from: string | undefined;
  added?: number;
  removed?: number;
}
export interface GitState {
  root: string;
  branch: string | undefined;
  files: ChangedFile[];
}

/**
 * Git refuses `--literal-pathspecs` beside any of these switches of the shell. The panel names only paths that git
 * itself reported, so it drops them and matches every path literally.
 */
const pathspecSwitches = ["GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS"];
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  for (const name of pathspecSwitches) delete env[name];
  return env;
}

function git(cwd: string, args: readonly string[]): Promise<{ code: number; text: string } | undefined> {
  return new Promise((done) => {
    execFile(
      "git",
      // Settings of a repository can name programs; none of them is started for a look at its state.
      ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "--literal-pathspecs", ...args],
      { cwd, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", env: environment() },
      (error, stdout) => {
        const code = error ? error.code : 0;
        done(typeof code === "number" ? { code, text: stdout } : undefined);
      },
    );
  });
}

export async function findRoot(cwd: string): Promise<string | undefined> {
  const found = await git(cwd, ["rev-parse", "--show-toplevel"]);
  return found?.code === 0 ? found.text.replace(/\n$/, "") : undefined;
}

/** `git status --porcelain=v1 -z -b`: a line about the branch, then `XY path`; a rename adds the old path as a field. */
export function parseStatus(text: string): { branch: string | undefined; files: ChangedFile[] } {
  const fields = text.split("\0");
  const files: ChangedFile[] = [];
  let branch: string | undefined;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (field.startsWith("## ")) {
      const name = field.slice(3).replace(/^No commits yet on /, "").replace(/\.\.\..*$/, "").replace(/ \[.*\]$/, "");
      branch = name === "HEAD (no branch)" ? "detached" : name;
    } else if (field.length > 3) {
      const state = field.slice(0, 2);
      files.push({ state, path: field.slice(3), from: /[RC]/.test(state) ? fields[++i] : undefined });
    }
  }
  return { branch, files };
}
/** `git diff --numstat -z`: `added, removed, path`; for a rename the path is empty and two fields follow. */
export function parseCounts(text: string): Map<string, { added: number; removed: number }> {
  const counts = new Map<string, { added: number; removed: number }>();
  const fields = text.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]!);
    if (!match) continue;
    const path = match[3] || fields[(i += 2)];
    // A binary file has "-" for both numbers.
    if (path) counts.set(path, { added: Number(match[1]) || 0, removed: Number(match[2]) || 0 });
  }
  return counts;
}

const plain = ["--no-ext-diff", "--no-textconv"];

export async function readState(root: string): Promise<GitState | undefined> {
  const [status, ...sides] = await Promise.all([
    git(root, ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=normal", "--ignore-submodules=all"]),
    git(root, ["diff", ...plain, "--numstat", "-z", "--ignore-submodules=all"]),
    git(root, ["diff", ...plain, "--cached", "--numstat", "-z", "--ignore-submodules=all"]),
  ]);
  if (status?.code !== 0) return undefined;
  const { branch, files } = parseStatus(status.text);
  for (const side of sides)
    for (const [path, { added, removed }] of parseCounts(side?.text ?? "")) {
      const file = files.find((item) => item.path === path);
      if (file) Object.assign(file, { added: (file.added ?? 0) + added, removed: (file.removed ?? 0) + removed });
    }
  return { root, branch, files };
}

function paint(line: string): Row {
  const text = clean(line);
  if (/^(?:\+\+\+|---|diff |index |new |deleted |old |similarity |dissimilarity |rename |copy |Binary )/.test(line)) return { text, color: "muted" };
  const colors: Record<string, Row["color"]> = { "@": "accent", "+": "success", "-": "error" };
  return { text, color: colors[line[0] ?? ""] };
}
const rowsOf = (text: string) => text.replace(/\n$/, "").split("\n").filter(Boolean).map(paint);

export async function readDiff(root: string, file: ChangedFile): Promise<Row[]> {
  // Two files that differ are exit code 1 here.
  const added = (path: string) => git(root, ["diff", ...plain, "--no-index", "--", "/dev/null", path]);
  let rows: Row[] | undefined;
  if (file.state === "??" && file.path.endsWith("/")) {
    const listed = await git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", file.path]);
    const paths = listed?.text.split("\0").filter(Boolean) ?? [];
    const texts = await Promise.all(paths.slice(0, maxNewFiles).map(added));
    rows = texts.flatMap((result) => rowsOf(result?.text ?? ""));
    if (paths.length > maxNewFiles) rows.push({ text: `... ${paths.length - maxNewFiles} more files in ${clean(file.path)}`, color: "muted" });
  } else {
    let result =
      file.state === "??"
        ? await added(file.path)
        : // Without the old path a rename would look like a new file.
          await git(root, ["diff", ...plain, "HEAD", "-M", "--", ...(file.from ? [file.from] : []), file.path]);
    // There is no HEAD before the first commit; only a file in the index can be new then.
    if (result?.code === 128 && result.text === "" && file.state[0] !== " ") result = await added(file.path);
    if (result === undefined || result.code > 1) return [{ text: "git could not show this change", color: "error" }];
    rows = rowsOf(result.text);
  }
  if (rows.length === 0) return [{ text: "no change in the text", color: "muted" }];
  return rows.length > maxDiffRows ? [...rows.slice(0, maxDiffRows), { text: `... ${rows.length - maxDiffRows} more lines`, color: "muted" }] : rows;
}
