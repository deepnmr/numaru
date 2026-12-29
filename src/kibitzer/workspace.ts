// Read-only looks at the project folder for the resident. Hidden files and key files do not exist for it.
import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";
import { clip } from "./events.ts";
import { gitEnvironment } from "../core/git-env.ts";

const readChars = 6000;
const fileBytes = 1024 * 1024;
const scanFiles = 5000;
const scanBytes = 64 * 1024 * 1024;
const scanMs = 10_000;
const matches = 40;

function hidden(path: string): boolean {
  return path
    .split(sep)
    .some(
      (part) =>
        part === "node_modules" ||
        (part.startsWith(".") && part !== "") ||
        /\.(?:key|pem|p12|pfx|ppk)$|^id_[a-z0-9]+$|^(?:mcp-)?auth\.json$|^models\.json$/i.test(part),
    );
}

/** The real path of a file inside the project, or an error the model can read. */
function inside(root: string, path: string): string {
  const base = realpathSync(root);
  const target = realpathSync(resolve(base, path));
  const rel = relative(base, target);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error("The path is outside the project folder.");
  if (hidden(rel)) throw new Error("Hidden and private files cannot be read.");
  return target;
}

function content(path: string): string | undefined {
  const info = statSync(path);
  if (!info.isFile()) return undefined;
  const buffer = Buffer.alloc(Math.min(info.size, fileBytes));
  const handle = openSync(path, "r");
  try {
    const length = readSync(handle, buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, length);
    return bytes.includes(0) ? undefined : bytes.toString("utf8");
  } finally {
    closeSync(handle);
  }
}

export function readFile(root: string, path: string, offset = 1, limit = 400): string {
  const text = content(inside(root, path));
  if (text === undefined) throw new Error("Not a text file.");
  const start = Math.max(1, Math.trunc(offset)) - 1;
  return clip(
    text.split("\n").slice(start, start + Math.max(1, Math.trunc(limit))).join("\n"),
    readChars,
  );
}

export interface ScanRequest {
  root: string;
  start: string;
  pattern: string;
  ignoreCase: boolean;
}

/** What git would show of the folder, so ignored files stay out. Undefined outside a repository. */
function listed(root: string, start: string): string[] | undefined {
  try {
    const args = ["-c", "core.fsmonitor=false", "--literal-pathspecs", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--"];
    const out = execFileSync("git", [...args, relative(root, start) || "."], {
      cwd: root,
      env: gitEnvironment(),
      timeout: 5000,
      maxBuffer: scanBytes,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return [...new Set(out.toString("utf8").split("\0").filter(Boolean))].sort().map((name) => join(root, name));
  } catch {
    return undefined;
  }
}

function* walk(start: string): Generator<string> {
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    // Links are not followed, so the scan cannot leave the project.
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)))
      if (hidden(entry.name)) continue;
      else if (entry.isDirectory()) queue.push(join(current, entry.name));
      else if (entry.isFile()) yield join(current, entry.name);
  }
}

/** The search itself; runs in the thread of scan.ts. */
export function scan({ root, start, pattern, ignoreCase }: ScanRequest, found: (line: string) => void): void {
  const wanted = new RegExp(pattern, ignoreCase ? "iu" : "u");
  let files = 0;
  let bytes = 0;
  let hits = 0;
  for (const file of statSync(start).isFile() ? [start] : (listed(root, start) ?? walk(start))) {
    const name = relative(root, file);
    if (hidden(name)) continue;
    if (++files > scanFiles || bytes > scanBytes) return found("(stopped: too much to search; name a folder)");
    let body: string | undefined;
    try {
      const info = lstatSync(file);
      if (!info.isFile() || info.size > fileBytes) continue;
      body = content(file);
    } catch {
      continue;
    }
    if (body === undefined) continue;
    bytes += body.length;
    for (const [index, line] of body.split("\n").entries()) {
      if (!wanted.test(line)) continue;
      if (++hits > matches) return found(`(stopped: more than ${matches} matches)`);
      found(`${name}:${index + 1}: ${clip(line.trim(), 200)}`);
    }
  }
}

/** Searches the project by regular expression. A pattern that runs away is ended after ten seconds. */
export function searchFiles(root: string, pattern: string, path = ".", ignoreCase = false, limitMs = scanMs): Promise<string> {
  if (!pattern.trim()) throw new Error("A pattern is required.");
  void new RegExp(pattern, "u");
  const request: ScanRequest = { root: realpathSync(root), start: inside(root, path), pattern, ignoreCase };
  return new Promise((done, fail) => {
    const lines: string[] = [];
    const worker = new Worker(new URL("./scan.ts", import.meta.url), { workerData: request, execArgv: [] });
    const finish = (note?: string) => {
      clearTimeout(timer);
      void worker.terminate();
      if (note) lines.push(note);
      done(lines.join("\n") || "No match.");
    };
    const timer = setTimeout(() => finish("(stopped: the search took too long)"), limitMs);
    worker.on("message", (message: { line?: string }) => {
      if (message.line === undefined) finish();
      else lines.push(message.line);
    });
    worker.on("error", (error) => {
      clearTimeout(timer);
      fail(error instanceof Error ? error : new Error(String(error)));
    });
  });
}
