// Read-only looks at the project folder for the resident. Hidden files and key files do not exist for it.
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { clip } from "./events.ts";

const readChars = 6000;
const fileBytes = 1024 * 1024;
const scanFiles = 5000;
const scanBytes = 64 * 1024 * 1024;
const scanMs = 5000;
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

/** Finds literal text, ignoring case. A pattern from a model is never run as a regular expression here. */
export function searchFiles(root: string, text: string, path = "."): string {
  const base = realpathSync(root);
  const needle = text.toLowerCase();
  if (!needle.trim()) throw new Error("Text to search is required.");
  const start = inside(root, path);
  const queue = [start];
  const found: string[] = [];
  const until = Date.now() + scanMs;
  let files = 0;
  let bytes = 0;
  let cut = false;
  while (queue.length > 0 && !cut) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = statSync(current).isDirectory()
        ? readdirSync(current, { withFileTypes: true })
        : undefined;
    } catch {
      continue;
    }
    const candidates: string[] = [];
    if (entries === undefined) candidates.push(current);
    else
      for (const entry of entries) {
        if (hidden(entry.name)) continue;
        // Links are not followed, so the scan cannot leave the project.
        if (entry.isDirectory()) queue.push(join(current, entry.name));
        else if (entry.isFile()) candidates.push(join(current, entry.name));
      }
    for (const file of candidates) {
      if (++files > scanFiles || bytes > scanBytes || Date.now() > until || found.length >= matches) {
        cut = true;
        break;
      }
      let body: string | undefined;
      try {
        body = content(file);
      } catch {
        continue;
      }
      if (body === undefined) continue;
      bytes += body.length;
      if (!body.toLowerCase().includes(needle)) continue;
      for (const [index, line] of body.split("\n").entries()) {
        if (!line.toLowerCase().includes(needle)) continue;
        found.push(`${relative(base, file)}:${index + 1}: ${clip(line.trim(), 200)}`);
        if (found.length >= matches) break;
      }
    }
  }
  if (found.length === 0) return cut ? "No match before the search limit." : "No match.";
  return `${found.join("\n")}${cut ? "\n(more was not searched)" : ""}`;
}
