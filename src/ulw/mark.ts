// A name for what the files of a project hold, so that proof can be told apart from proof of an older state.
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const timeoutMs = 10_000;
/** State and proof of the runs themselves lie in the project and change all the time. */
const ownFolders = ["**/.numaru/**", "**/.omo/**"];

/** Switches of the shell that would read the patterns below another way, or turn them off. */
const pathspecSwitches = ["GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS"];

function git(cwd: string, args: readonly string[], more: Record<string, string> = {}): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...more };
  for (const name of pathspecSwitches) delete env[name];
  return new Promise((done, fail) => {
    execFile(
      "git",
      // Settings of a repository can name programs; none of them is started for a look at its state.
      ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.compression=0", ...args],
      { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, encoding: "utf8", env },
      (error, stdout) => (error ? fail(error) : done(stdout.trimEnd())),
    );
  });
}

/**
 * The id of the tree that a commit of everything in the folder would have, new files included and ignored ones not.
 * It is the same before and after that commit. Index and objects are written to a temporary folder, so the repository
 * stays as it is. Undefined outside a repository and when git fails or takes too long.
 */
export async function projectMark(cwd: string): Promise<string | undefined> {
  let dir: string | undefined;
  try {
    const [root, index, objects] = (await git(cwd, ["rev-parse", "--show-toplevel", "--git-path", "index", "--git-path", "objects"])).split("\n");
    dir = mkdtempSync(join(tmpdir(), "numaru-mark-"));
    mkdirSync(join(dir, "objects"));
    const original = resolve(cwd, index!);
    const copy = join(dir, "index");
    if (existsSync(original)) {
      // Git looks twice at files that are as young as the index. A copy with a new date would hide a quick change.
      const { atime, mtime } = statSync(original);
      copyFileSync(original, copy);
      utimesSync(copy, atime, mtime);
    }
    const env = {
      GIT_INDEX_FILE: copy,
      GIT_OBJECT_DIRECTORY: join(dir, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [resolve(cwd, objects!), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter),
    };
    await git(root!, ["add", "--all", "--", ".", ...ownFolders.map((name) => `:(exclude,glob)${name}`)], env);
    await git(root!, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...ownFolders.map((name) => `:(glob)${name}`)], env);
    return await git(root!, ["write-tree"], env);
  } catch {
    return undefined;
  } finally {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
}
