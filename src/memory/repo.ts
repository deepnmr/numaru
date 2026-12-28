// One memory repository. Every change is one commit, made under a lock, or it leaves no trace at all.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { childEnvironment } from "../core/child-environment.ts";
import { withLockSync } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { redactSecrets } from "../core/secrets.ts";
import { MemoryError, plainFolder, repoPath, secretLike, shortHash } from "./files.ts";
import { preCommit } from "./hook.ts";

/** The repository holds changes nobody committed, so nothing is added on top of them. */
export class DirtyMemory extends MemoryError {}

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
}
const gitEnv = (): NodeJS.ProcessEnv => ({
  ...childEnvironment(),
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  // Signing, hooks or aliases of the user must not change how memory is kept.
  GIT_CONFIG_GLOBAL: devNull,
});

export function git(dir: string, args: readonly string[], options: GitOptions = {}): GitResult {
  const mask = process.umask(0o077);
  try {
    const done = spawnSync("git", args, {
      cwd: dir,
      env: gitEnv(),
      input: options.input,
      encoding: "utf8",
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
    });
    if (done.error) {
      const { code } = done.error as NodeJS.ErrnoException;
      if (code === "ENOENT" && existsSync(dir)) throw new MemoryError("Memory needs git, and git was not found.");
      throw new MemoryError(`git ${args[0]} failed: ${done.error.message}`);
    }
    const result = { code: done.status ?? 1, stdout: done.stdout, stderr: done.stderr };
    if (result.code !== 0 && options.accept !== "any")
      throw new MemoryError(`git ${args[0]} failed: ${redactSecrets(result.stderr.trim() || result.stdout.trim()).text.slice(0, 600)}`);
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
    return withLockSync(join(this.runtime, "locks", "write"), change, { waitMs: 5000, staleMs: 120_000 });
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
    const out = Buffer.from(this.run(["cat-file", "--batch"], { input: `${wanted.map((path) => tree.get(path)).join("\n")}\n` }).stdout, "utf8");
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
        writeFileSync(file, text, { mode: 0o600 });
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
    this.settle();
    const dirty = this.status();
    if (dirty.length > 0)
      throw new DirtyMemory(
        `The memory repository has uncommitted changes (${dirty.slice(0, 5).map((row) => row.slice(3)).join(", ")}). Commit or undo them in ${this.dir} first.`,
      );
  }

  /** Plans a change on the current files and commits it. Returns undefined when nothing would change. */
  write(plan: () => Changes, message: string, trailers: Readonly<Record<string, string>> = {}): Written | undefined {
    const written = this.lock(() => {
      this.requireClean();
      const changes: Changes = new Map([...plan()].filter(([path, text]) => (this.read(path) ?? null) !== text));
      if (changes.size === 0) return undefined;
      for (const [path, text] of changes)
        if (text !== null && (secretLike(path) || secretLike(text)))
          throw new MemoryError(`Refusing to save secret-shaped text (${secretLike(path) ? "in a file name" : path}).`);
      const subject = message.trim().split(/\r?\n/)[0]!.slice(0, 200);
      if (secretLike(message)) throw new MemoryError("Refusing to save secret-shaped text (in the reason).");
      const paths = [...changes.keys()];
      const marker = join(this.runtime, "pending-write.json");
      writePrivateFile(
        marker,
        JSON.stringify({ files: Object.fromEntries([...changes].map(([path, text]) => [path, text === null ? null : shortHash(text, 64)])) }),
      );
      try {
        this.put(changes);
        this.run(["add", "-A", "--", ...paths]);
        const tail = Object.entries(trailers).map(([key, value]) => `${key}: ${value}`);
        this.run(["commit", "--quiet", "--no-verify", "-m", [message.trim(), ...(tail.length ? ["", ...tail] : [])].join("\n")], { timeoutMs: 120_000 });
      } catch (error) {
        this.restore(paths);
        rmSync(marker, { force: true });
        throw error;
      }
      rmSync(marker, { force: true });
      return { sha: this.head()!, subject, paths };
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
  mirror(): void {
    const url = this.mirrorUrl();
    if (!url) return;
    const child = spawn("git", ["push", "--quiet", url, "main:main"], {
      cwd: this.dir,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
    });
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => (said = `${said}${chunk.toString()}`.slice(-2000)));
    const note = (result: string) => {
      const before = existsSync(this.mirrorLog) ? readFileSync(this.mirrorLog, "utf8").split("\n").slice(-200).join("\n") : "";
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
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      encoding: "utf8",
      timeout: timeoutMs,
    });
    return done.status === 0 ? undefined : redactUrl((done.stderr || done.error?.message || "git push failed").trim());
  }

  /** Packs loose objects, at most twice a day and only when there are many. Never removes what no pack holds. */
  maintain(now = Date.now()): boolean {
    const stamp = Number(this.run(["config", "--local", "--get", "numaru.packedAt"], { accept: "any" }).stdout);
    if (now - stamp < 12 * 3_600_000) return false;
    this.run(["config", "--local", "numaru.packedAt", String(now)]);
    if (Number(/^count: (\d+)$/m.exec(this.run(["count-objects", "-v"]).stdout)?.[1] ?? 0) < 2000) return false;
    const child = spawn("git", ["maintenance", "run", "--task=loose-objects", "--quiet"], { cwd: this.dir, env: gitEnv(), stdio: "ignore" });
    child.on("error", () => {});
    child.on("close", (code) => {
      if (code === 0) spawn("git", ["prune-packed", "--quiet"], { cwd: this.dir, env: gitEnv(), stdio: "ignore" }).on("error", () => {}).unref();
    });
    child.unref();
    return true;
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
