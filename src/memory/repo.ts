// One memory repository. Every change is one commit, made under a lock, or it leaves no trace at all.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childEnvironment } from "../core/child-environment.ts";
import { withLockSync } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { programIn } from "../core/process.ts";
import { redactSecrets } from "../core/secrets.ts";
import { MemoryError, plainFolder, repoPath, secretLike, shortHash } from "./files.ts";
import { receiptTrailers, stampChanges, WorktreeSnapshot, type Receipt } from "./provenance.ts";
import { provenanceLine } from "./receipt-key.ts";
import { preCommit } from "./hook.ts";

/** The repository holds changes nobody committed, so nothing is added on top of them. */
export class DirtyMemory extends MemoryError {}
/** A lock file of git itself is in the way. Git never removes one that a killed command left. */
export class GitLocked extends MemoryError {
  constructor(path: string) {
    super(`A lock file of git is in the way: ${path}. Another git command is at work on this memory, or one that was killed left it behind. Try again; if it stays, /memory unlock removes it.`);
  }
}

interface LockFile {
  path: string;
  ino: number;
  changedAt: number;
}
/** The lock files in a git folder that can stop a change. */
export function gitLocks(gitDir: string): LockFile[] {
  const refs = join(gitDir, "refs");
  const names = [
    ...["index", "HEAD", "packed-refs", "config"].map((name) => join(gitDir, `${name}.lock`)),
    ...(existsSync(refs) ? readdirSync(refs, { recursive: true }).map((name) => join(refs, String(name))).filter((path) => path.endsWith(".lock")) : []),
  ];
  return names.flatMap((path) => {
    const found = lockFile(path);
    return found ? [found] : [];
  });
}
function lockFile(path: string): LockFile | undefined {
  try {
    const { ino, mtimeMs } = lstatSync(path);
    return { path, ino, changedAt: mtimeMs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
/** Removes a lock file unless it is another one than the one that was looked at. */
export function removeLock(seen: LockFile): boolean {
  const now = lockFile(seen.path);
  if (now && (now.ino !== seen.ino || now.changedAt !== seen.changedAt)) return false;
  rmSync(seen.path, { force: true });
  return true;
}
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const pause = (ms: number) => void Atomics.wait(sleeper, 0, 0, ms);
const settleMs = 300;
const busyMs = 1000;
/**
 * `maintain` runs outside the write lock, and its prune removes object folders that are empty. A writer that has just
 * found such a folder then fails with this message, and succeeds when it tries again.
 */
const folderPruned = /unable to create temporary file: No such file or directory/i;
const pruneWaitsMs = [25, 50, 100, 200];

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface GitOptions {
  input?: string;
  timeoutMs?: number;
  /** Codes other than 0 that are an answer, not a failure. */
  accept?: "any";
  /** A file to use as the index instead of the one of the folder. */
  index?: string;
  /** "latin1" gives one letter for each byte, for output whose sizes count bytes. */
  encoding?: "latin1";
}
const gitEnv = (): NodeJS.ProcessEnv => ({
  ...childEnvironment(),
  // What git says is compared with English text below.
  LC_ALL: "C",
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  // Signing, hooks or aliases of the user must not change how memory is kept.
  // Git for Windows opens "/dev/null" as its null device, but not the name Node.js gives it there.
  GIT_CONFIG_GLOBAL: "/dev/null",
  // Reading takes no lock, so a reader that is killed leaves none.
  GIT_OPTIONAL_LOCKS: "0",
});
// New objects reach the disk before a commit counts as done, and no program named in the configuration is started.
const always = ["-c", "core.fsync=committed", "-c", "core.fsmonitor=false"];

/** For a push the keys and helpers of the user are needed, but nothing that points git to another repository. */
const pushEnv = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !elsewhere.test(name))),
  GIT_TERMINAL_PROMPT: "0",
});
const elsewhere = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|SHALLOW_FILE|GRAFT_FILE|REPLACE_REF_BASE|CONFIG|CONFIG_PARAMETERS)$/;

export function git(dir: string, args: readonly string[], options: GitOptions = {}): GitResult {
  const mask = process.umask(0o077);
  try {
    const attempt = () =>
      spawnSync("git", [...always, ...args], {
        cwd: dir,
        env: options.index === undefined ? gitEnv() : { ...gitEnv(), GIT_INDEX_FILE: options.index },
        input: options.input,
        encoding: options.encoding ?? "utf8",
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
      });
    let done = attempt();
    if (args[0] === "add" || args[0] === "commit")
      for (const ms of pruneWaitsMs) {
        if (done.error || done.status === 0 || !folderPruned.test(done.stderr)) break;
        pause(ms);
        done = attempt();
      }
    if (done.error) {
      const { code } = done.error as NodeJS.ErrnoException;
      if (code === "ENOENT" && existsSync(dir)) throw new MemoryError("Memory needs git, and git was not found.");
      throw new MemoryError(`git ${args[0]} failed: ${done.error.message}`);
    }
    const result = { code: done.status ?? 1, stdout: done.stdout, stderr: done.stderr };
    if (result.code !== 0 && options.accept !== "any") {
      const lock = /Unable to create '(.+?\.lock)'/.exec(result.stderr)?.[1];
      if (lock) throw new GitLocked(lock);
      throw new MemoryError(`git ${args[0]} failed: ${redactSecrets(result.stderr.trim() || result.stdout.trim()).text.slice(0, 600)}`);
    }
    return result;
  } finally {
    process.umask(mask);
  }
}

export interface Commit {
  sha: string;
  subject: string;
  time: number;
  trailers: Record<string, string>;
  paths: string[];
}
/** The commit with the first files. They are the same for everybody, so nobody is told about them. */
export const startSubject = "chore: start memory";
/** New text of a file, or null to remove it. */
export type Changes = Map<string, string | null>;
export interface Written {
  sha: string;
  subject: string;
  paths: string[];
}

export class Repo {
  id: string;
  root: string;
  dir: string;
  runtime: string;
  private base: string;
  private trees = new Map<string, Map<string, string>>();
  private times: { rev: string; map: Map<string, number> } | undefined;

  /** `base` is numaru's folder; the repository lies in `memory/agents/<id>/repo` below it. */
  constructor(base: string, id: string) {
    this.base = base;
    this.id = id;
    this.root = join(base, "memory", "agents", id);
    this.dir = join(this.root, "repo");
    this.runtime = join(this.root, "runtime");
  }

  exists(): boolean {
    return plainFolder(this.base, ["memory", "agents", this.id, "repo"]) !== undefined && existsSync(join(this.dir, ".git"));
  }
  run(args: readonly string[], options?: GitOptions): GitResult {
    return git(this.dir, args, options);
  }
  lock<T>(change: () => T): T {
    plainFolder(this.base, ["memory", "agents", this.id, "runtime", "locks"], true);
    return withLockSync(
      join(this.runtime, "locks", "write"),
      () => {
        // The mark is there only while somebody holds the lock. Whoever finds one follows a process that was killed.
        const mark = join(this.runtime, "locks", "at-work");
        if (existsSync(mark)) this.reclaim();
        writeFileSync(mark, "", { mode: 0o600 });
        try {
          return change();
        } finally {
          rmSync(mark, { force: true });
        }
      },
      { waitMs: 5000 },
    );
  }
  /** Removes the git locks of a writer that is gone, unless a git command of it may still be running. */
  private reclaim(): void {
    const left = gitLocks(join(this.dir, ".git"));
    if (left.length === 0) return;
    pause(settleMs);
    const quiet = programIn("git", this.root) === false;
    for (const lock of left) if (!quiet || !removeLock(lock)) throw new GitLocked(lock.path);
  }

  /** Creates the repository with its first files. Does nothing when there already is one. */
  init(seeds: Changes): void {
    if (this.exists() && this.head() !== undefined) return;
    this.lock(() => {
      if (this.exists() && this.head() !== undefined) return;
      plainFolder(this.base, ["memory", "agents", this.id, "repo"], true);
      git(this.dir, ["init", "--quiet", "--template="]);
      git(this.dir, ["symbolic-ref", "HEAD", "refs/heads/main"]);
      this.prepare();
      this.put(seeds);
      git(this.dir, ["add", "-A"]);
      git(this.dir, ["commit", "--quiet", "--allow-empty", "--no-verify", "-m", startSubject]);
    });
  }
  /** Settings and the hook of the repository; also run to repair them. */
  prepare(): void {
    const hooks = join(this.dir, ".git", "hooks");
    mkdirSync(hooks, { recursive: true, mode: 0o700 });
    writeFileSync(join(hooks, "pre-commit"), preCommit, { mode: 0o700 });
    chmodSync(join(hooks, "pre-commit"), 0o700);
    for (const [key, value] of [
      ["user.name", "numaru memory"],
      ["user.email", `${shortHash(this.id, 12)}@memory.numaru.local`],
      ["commit.gpgsign", "false"],
      ["core.autocrlf", "false"],
      ["core.quotePath", "false"],
      ["core.hooksPath", hooks],
      // A commit must never wait for a repack; `maintain` packs in the background.
      ["gc.auto", "0"],
      ["maintenance.auto", "false"],
    ] as const)
      git(this.dir, ["config", "--local", key, value]);
  }

  head(): string | undefined {
    if (!existsSync(join(this.dir, ".git"))) return undefined;
    const { code, stdout } = this.run(["rev-parse", "--verify", "--quiet", "HEAD"], { accept: "any" });
    return code === 0 ? stdout.trim() || undefined : undefined;
  }
  status(): string[] {
    return this.run(["status", "--porcelain", "--untracked-files=all"]).stdout.split("\n").filter(Boolean);
  }
  has(rev: string): boolean {
    return this.run(["cat-file", "-e", `${rev}^{commit}`], { accept: "any" }).code === 0;
  }
  /** Paths and object ids at a commit. A commit never changes, so the answer is kept. */
  tree(rev: string): Map<string, string> {
    const known = this.trees.get(rev);
    if (known) return known;
    const found = new Map<string, string>();
    for (const row of this.run(["ls-tree", "-r", "-z", rev]).stdout.split("\0")) {
      const match = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(row);
      if (match) found.set(match[2]!, match[1]!);
    }
    if (this.trees.size > 8) this.trees.delete(this.trees.keys().next().value!);
    this.trees.set(rev, found);
    return found;
  }
  /** Texts of several files at a commit, read by one process. */
  texts(rev: string, paths: readonly string[]): Map<string, string> {
    const tree = this.tree(rev);
    const wanted = paths.filter((path) => tree.has(path));
    const found = new Map<string, string>();
    if (wanted.length === 0) return found;
    // Read as text, a file that is not UTF-8 would change its length, and every file after it would be cut at a wrong place.
    const out = Buffer.from(this.run(["cat-file", "--batch"], { input: `${wanted.map((path) => tree.get(path)).join("\n")}\n`, encoding: "latin1" }).stdout, "latin1");
    let at = 0;
    for (const path of wanted) {
      const line = out.indexOf(10, at);
      const size = Number(out.toString("utf8", at, line).split(" ")[2]);
      if (line < 0 || !Number.isInteger(size)) break;
      found.set(path, out.toString("utf8", line + 1, line + 1 + size));
      at = line + 1 + size + 1;
    }
    return found;
  }
  show(rev: string, path: string): string | undefined {
    const { code, stdout } = this.run(["show", `${rev}:${path}`], { accept: "any" });
    return code === 0 ? stdout : undefined;
  }
  /** When each path was last changed, for listing the newest first. */
  changedAt(rev: string): Map<string, number> {
    if (this.times?.rev === rev) return this.times.map;
    const map = new Map<string, number>();
    let time = 0;
    for (const row of this.run(["log", "--format=%x01%ct", "--name-only", rev]).stdout.split("\n"))
      if (row.startsWith("\u0001")) time = Number(row.slice(1));
      else if (row && !map.has(row)) map.set(row, time);
    this.times = { rev, map };
    return map;
  }
  log(range: string, more: readonly string[] = []): Commit[] {
    return this.run(["log", "--format=%x01%H%x02%s%x02%ct%x02%(trailers:only,unfold)%x02", "--name-only", ...more, range])
      .stdout.split("\u0001")
      .slice(1)
      .map((row) => {
        const [sha = "", subject = "", time = "", trailers = "", paths = ""] = row.split("\u0002");
        return {
          sha,
          subject,
          time: Number(time) * 1000,
          trailers: Object.fromEntries(
            trailers.split("\n").flatMap((line) => {
              const match = /^([A-Za-z-]+): (.*)$/.exec(line);
              return match ? [[match[1]!, match[2]!]] : [];
            }),
          ),
          paths: paths.split("\n").filter(Boolean),
        };
      });
  }
  /** Text of a file as it is on disk now. Refuses to look through a link. */
  read(path: string): string | undefined {
    const file = join(this.dir, repoPath(this.dir, path, "path", "any"));
    try {
      if (!lstatSync(file).isFile()) return undefined;
    } catch {
      return undefined;
    }
    const bytes = readFileSync(file);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new MemoryError(`${path} is not UTF-8 text. Convert it before it is changed.`);
    }
  }

  private put(changes: Changes): void {
    for (const [path, text] of changes) {
      const file = join(this.dir, path);
      if (text === null) rmSync(file, { force: true });
      else {
        for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1)) ensurePrivateDir(join(this.dir, path.slice(0, at)));
        // Written elsewhere and moved: a crash leaves the old file or the new one, never half of it.
        const temporary = join(this.runtime, "locks", "next-file");
        writeFileSync(temporary, text, { mode: 0o600 });
        renameSync(temporary, file);
      }
    }
  }
  private restore(paths: readonly string[]): void {
    this.run(["reset", "--quiet"], { accept: "any" });
    const head = this.head();
    const known = head ? this.tree(head) : new Map<string, string>();
    for (const path of paths)
      if (known.has(path)) this.run(["checkout", "--quiet", "HEAD", "--", path]);
      else rmSync(join(this.dir, path), { force: true });
  }
  /** Takes back a change whose process died between writing the files and committing them. */
  private settle(): void {
    const marker = join(this.runtime, "pending-write.json");
    const saved = readJsonFile(marker);
    if (!isRecord(saved)) return;
    const planned = isRecord(saved.files) ? saved.files : {};
    this.run(["reset", "--quiet"], { accept: "any" });
    const head = this.head();
    const known = head ? this.tree(head) : new Map<string, string>();
    this.restore(
      Object.entries(planned).flatMap(([path, sum]) => {
        const now = this.read(path);
        // Only what this change wrote; text somebody else put there since then stays.
        return (now === undefined ? known.has(path) && sum === null : shortHash(now, 64) === sum) ? [path] : [];
      }),
    );
    rmSync(marker, { force: true });
  }
  /** Clears the way for a change: throws when somebody left uncommitted work. Call it inside `lock`. */
  requireClean(): void {
    const locked = () => gitLocks(join(this.dir, ".git"))[0];
    for (const until = Date.now() + busyMs; locked() && Date.now() < until; ) pause(50);
    const lock = locked();
    if (lock) throw new GitLocked(lock.path);
    this.settle();
    const dirty = this.status();
    if (dirty.length > 0)
      throw new DirtyMemory(
        `The memory repository has uncommitted changes (${dirty.slice(0, 5).map((row) => row.slice(3)).join(", ")}). Commit or undo them in ${this.dir} first, or take them over with /memfs adopt.`,
      );
  }

  /** Plans a change on the current files and commits it. Returns undefined when nothing would change. */
  write(plan: () => Changes, message: string, trailers: Readonly<Record<string, string>> = {}, origin?: Receipt | WorktreeSnapshot): Written | undefined {
    const written = this.lock(() => {
      this.requireClean();
      const changes = stampChanges(this, plan(), origin);
      if (changes.size === 0) return undefined;
      for (const [path, text] of changes)
        if (text !== null && (secretLike(path) || secretLike(text)))
          throw new MemoryError(`Refusing to save secret-shaped text (${secretLike(path) ? "in a file name" : path}).`);
      const subject = message.trim().split(/\r?\n/)[0]!.slice(0, 200);
      if (secretLike(message)) throw new MemoryError("Refusing to save secret-shaped text (in the reason).");
      if (/^\s*Numaru-Claim-[\w-]+\s*:/im.test(message)) throw new MemoryError("Claim trailers are reserved.");
      const receipt = origin instanceof WorktreeSnapshot ? undefined : origin;
      const paths = [...changes.keys()];
      const marker = join(this.runtime, "pending-write.json");
      writePrivateFile(
        marker,
        JSON.stringify({ files: Object.fromEntries([...changes].map(([path, text]) => [path, text === null ? null : shortHash(text, 64)])) }),
      );
      try {
        this.put(changes);
        this.run(["add", "-A", "--", ...paths]);
        const tail = Object.entries({ ...trailers, ...(receipt && receiptTrailers(receipt)) }).map(([key, value]) => `${key}: ${value}`);
        this.run(["commit", "--quiet", "--no-verify", "-m", [message.trim(), ...(tail.length ? ["", ...tail] : [])].join("\n")], { timeoutMs: 120_000 });
      } catch (error) {
        try {
          this.restore(paths);
          rmSync(marker, { force: true });
        } catch {
          // The marker stays, so the next change takes this one back. What went wrong first says more.
        }
        throw error;
      }
      rmSync(marker, { force: true });
      return { sha: this.head()!, subject, paths };
    });
    if (written) this.mirror();
    return written;
  }

  /**
   * Commits what somebody changed in the repository by hand, so that the memory can be written again. Under the same
   * lock and screens as every other change, and the commit check runs; a refusal leaves every file as it was found,
   * since the changes belong to somebody else. Undefined when there is nothing to take.
   */
  adopt(trailers: Readonly<Record<string, string>> = {}): Written | undefined {
    const written = this.lock(() => {
      const locked = gitLocks(join(this.dir, ".git"))[0];
      if (locked) throw new GitLocked(locked.path);
      // A change of this program that was cut off is taken back first: it is no edit of anybody else.
      this.settle();
      const fields = this.run(["status", "--porcelain", "-z", "--untracked-files=all"]).stdout.split("\0");
      const paths = new Set<string>();
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i]!;
        if (field.length < 4) continue;
        paths.add(field.slice(3));
        if (/^[RC]/.test(field)) paths.add(fields[++i]!);
      }
      if (paths.size === 0) return undefined;
      const list = [...paths].sort();
      const refuse = (reason: string) => {
        this.run(["reset", "--quiet"], { accept: "any" });
        return new MemoryError(`The changes were not taken over and stay as they are: ${reason}`);
      };
      for (const path of list) {
        const text = this.read(path);
        if (text && provenanceLine(text) !== undefined) throw refuse("remove the reserved provenance header first.");
        if (secretLike(path) || (text !== undefined && secretLike(text))) throw refuse(`${secretLike(path) ? "a file name" : path} holds something that looks like a secret.`);
      }
      this.run(["add", "-A", "--", ...list]);
      const tail = Object.entries({ "Numaru-Writer": "external", "Numaru-External-Paths": list.join(", "), ...trailers }).map(([key, value]) => `${key}: ${value}`);
      const done = this.run(["commit", "--quiet", "-m", ["chore(memory): adopt external edit", "", ...tail].join("\n")], { accept: "any", timeoutMs: 120_000 });
      if (done.code !== 0) throw refuse(redactSecrets(`${done.stdout}${done.stderr}`.trim()).text.slice(0, 1000));
      return { sha: this.head()!, subject: "chore(memory): adopt external edit", paths: list };
    });
    if (written) this.mirror();
    return written;
  }

  // A copy the user keeps elsewhere: pushed to after every commit, never read from.
  mirrorUrl(): string | undefined {
    return this.run(["config", "--local", "--get", "numaru.mirror"], { accept: "any" }).stdout.trim() || undefined;
  }
  get mirrorLog(): string {
    return join(this.runtime, "mirror.log");
  }
  /** Commits of main the copy is not known to have; all of them when it cannot be reached. Reads nothing from it. */
  ahead(): number {
    const remote = spawnSync("git", ["ls-remote", this.mirrorUrl() ?? "", "refs/heads/main"], { cwd: this.dir, env: pushEnv(), encoding: "utf8", timeout: 10_000 });
    const sha = remote.status === 0 ? (remote.stdout.trim().split(/\s+/)[0] ?? "") : "";
    const known = sha !== "" && this.has(sha);
    return Number(this.run(["rev-list", "--count", known ? `${sha}..main` : "main"], { accept: "any" }).stdout.trim()) || 0;
  }
  mirror(): void {
    const url = this.mirrorUrl();
    if (!url) return;
    const child = spawn("git", ["push", "--quiet", url, "main:main"], {
      cwd: this.dir,
      env: pushEnv(),
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
      timeout: 60_000,
    });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => (said = `${said}${chunk.toString()}`.slice(-2000)));
    const note = (result: string) => {
      const before = existsSync(this.mirrorLog) ? readFileSync(this.mirrorLog, "utf8").split("\n").slice(-1000).join("\n") : "";
      writePrivateFile(this.mirrorLog, `${before}${new Date().toISOString()} ${result}\n`);
    };
    child.on("error", (error) => note(error.message));
    child.on("close", (code) => note(code === 0 ? "pushed" : `failed: ${redactUrl(said.trim().replace(/\s+/g, " "))}`));
    child.unref();
    (child.stderr as unknown as { unref?(): void }).unref?.();
  }
  push(timeoutMs: number): string | undefined {
    const done = spawnSync("git", ["push", "--quiet", this.mirrorUrl() ?? "", "main:main"], {
      cwd: this.dir,
      env: pushEnv(),
      encoding: "utf8",
      timeout: timeoutMs,
    });
    return done.status === 0 ? undefined : redactUrl((done.stderr || done.error?.message || "git push failed").trim());
  }

  /**
   * At most twice a day, in the background: folds many packs, drops old reflog entries, and removes objects nothing
   * reaches only after two weeks, so that what a writer has just made is never touched; then packs loose objects
   * when there are many. Returns the steps it started.
   */
  maintain(now = Date.now()): string[][] {
    const stamp = Number(this.run(["config", "--local", "--get", "numaru.packedAt"], { accept: "any" }).stdout);
    if (now - stamp < 12 * 3_600_000) return [];
    this.run(["config", "--local", "numaru.packedAt", String(now)]);
    const counted = this.run(["count-objects", "-v"]).stdout;
    const count = (name: string) => Number(new RegExp(`^${name}: (\\d+)$`, "m").exec(counted)?.[1] ?? 0);
    const steps = [
      ...(count("packs") >= 16 ? [["repack", "-d", "-l", "--geometric=2", "--quiet"]] : []),
      ["reflog", "expire", "--expire=30.days.ago", "--expire-unreachable=1.day.ago", "--all"],
      ["prune", "--expire=2.weeks.ago"],
      ...(count("count") >= 2000 ? [["maintenance", "run", "--task=loose-objects", "--quiet"], ["prune-packed", "--quiet"]] : []),
    ];
    const next = (at: number) => {
      if (at >= steps.length) return;
      const child = spawn("git", [...always, ...steps[at]!], { cwd: this.dir, env: gitEnv(), stdio: "ignore", timeout: 600_000 });
      child.on("error", () => {});
      child.on("close", (code) => code === 0 && next(at + 1));
      child.unref();
    };
    next(0);
    return steps;
  }
}

export const redactUrl = (text: string): string =>
  redactSecrets(text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1***@").replace(/(^|[\s'"(])[^\s:/@]+@([^\s:/@]+):/g, "$1***@$2:")).text;

/** Removes what sessions in passing folders left: records without a memory that nobody touched for a week. */
export function dropAbandoned(base: string, now = Date.now()): string[] {
  const root = plainFolder(base, ["memory", "agents"]);
  if (root === undefined) return [];
  return readdirSync(root).filter((id) => {
    const dir = join(root, id);
    if (existsSync(join(dir, "repo"))) return false;
    const newest = (path: string, depth: number): number => {
      const info = lstatSync(path);
      if (!info.isDirectory() || depth === 0) return info.mtimeMs;
      return Math.max(info.mtimeMs, ...readdirSync(path).map((name) => newest(join(path, name), depth - 1)));
    };
    if (now - newest(dir, 4) < 7 * 86_400_000) return false;
    rmSync(dir, { recursive: true, force: true });
    return true;
  });
}
