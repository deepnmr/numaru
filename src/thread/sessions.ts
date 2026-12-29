// What the saved conversations tell: who a session is without reading all of it, and what was said in it.
import { closeSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../core/private-files.ts";
import { redactSecrets } from "../core/secrets.ts";
import { fail, type Failure, type Outcome } from "./errors.ts";
import { normalName } from "./address.ts";
import * as limits from "./limits.ts";

const windowBytes = 64 * 1024;
const titleChars = 60;
/** Session entry type of a message that came from another session. */
export const deliveryType = "thread-delivery";

export interface Facts {
  id: string;
  cwd: string;
  created_at: string;
  updated_at: string | null;
  name: string | null;
  /** Start of the first request; stands in for a missing name. */
  opening: string | null;
}

const parse = (line: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};
const plain = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part: unknown) => (isRecord(part) && part.type === "text" ? String(part.text) : "")).join(" ")
      : "";

/** Reads both ends of a session file. Undefined when it is not one. */
export function readFacts(path: string): Facts | undefined {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return undefined;
  }
  try {
    const { size } = fstatSync(fd);
    const piece = (from: number, length: number) => {
      const buffer = Buffer.alloc(length);
      return buffer.toString("utf8", 0, readSync(fd, buffer, 0, length, from));
    };
    const head = piece(0, Math.min(size, windowBytes)).split("\n");
    const header = parse(head[0] ?? "");
    if (header?.type !== "session" || typeof header.id !== "string" || typeof header.cwd !== "string" || typeof header.timestamp !== "string") return undefined;
    // The first piece of the tail may be the end of a longer line.
    const tail = size > windowBytes ? piece(Math.max(windowBytes, size - windowBytes), Math.min(windowBytes, size - windowBytes)).split("\n").slice(1) : [];
    let name: string | null = null;
    let opening: string | null = null;
    for (const line of [...head, ...tail]) {
      const entry = parse(line);
      if (entry?.type === "session_info") name = (typeof entry.name === "string" && entry.name.trim()) || null;
      if (opening === null && entry?.type === "message" && isRecord(entry.message) && entry.message.role === "user")
        opening = [...redactSecrets(plain(entry.message.content)).text.replace(/\s+/g, " ").trim()].slice(0, titleChars).join("") || null;
    }
    // Only a complete last line proves when the session was last active.
    const last = parse((tail.length > 0 ? tail : head).findLast((line) => line.trim() !== "") ?? "");
    return { id: header.id, cwd: header.cwd, created_at: header.timestamp, updated_at: typeof last?.timestamp === "string" ? last.timestamp : null, name, opening };
  } finally {
    closeSync(fd);
  }
}

export interface Saved extends Facts {
  file: string;
}
/** Folder name the engine gives the sessions of a working folder, without its end: folders below it begin the same way. */
const folderPrefix = (cwd: string) => `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}-`;

function listed(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Saved sessions with this id, else with this name in the given working folders (all of them without `roots`). */
export function findSaved(agentDir: string, address: string, roots: readonly string[] | undefined, idOnly = false): Saved[] {
  const top = join(agentDir, "sessions");
  const read = (file: string): Saved[] => {
    const facts = readFacts(file);
    return facts ? [{ ...facts, file }] : [];
  };
  const folders = listed(top).filter((name) => name.startsWith("--"));
  const byId = folders.flatMap((folder) =>
    listed(join(top, folder))
      .filter((name) => name.endsWith(`_${address}.jsonl`))
      .flatMap((name) => read(join(top, folder, name)))
      .filter(({ id }) => id === address),
  );
  if (byId.length > 0 || idOnly) return byId;
  const wanted = normalName(address);
  const prefixes = roots?.map(folderPrefix);
  return folders
    .filter((folder) => !prefixes || prefixes.some((prefix) => folder.startsWith(prefix)))
    .flatMap((folder) =>
      listed(join(top, folder))
        .filter((name) => name.endsWith(".jsonl"))
        .flatMap((name) => read(join(top, folder, name)))
        .filter(({ name }) => name !== null && normalName(name) === wanted),
    );
}

/** Saved sessions whose id begins like this. */
export function findSavedByStart(agentDir: string, start: string): Saved[] {
  const top = join(agentDir, "sessions");
  return listed(top)
    .filter((name) => name.startsWith("--"))
    .flatMap((folder) => listed(join(top, folder)).map((name) => join(top, folder, name)))
    .filter((file) => file.endsWith(".jsonl") && file.slice(file.lastIndexOf("_") + 1).startsWith(start))
    .flatMap((file) => {
      const facts = readFacts(file);
      return facts?.id.startsWith(start) ? [{ ...facts, file }] : [];
    });
}

/** Which of these messages the saved conversation holds. */
export function heldMessages(file: string | undefined, ids: readonly string[]): Set<string> {
  const found = new Set<string>();
  if (file === undefined) return found;
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return found;
  }
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    let rest = "";
    for (let count = readSync(fd, buffer); count > 0; count = readSync(fd, buffer)) {
      const lines = (rest + buffer.toString("latin1", 0, count)).split("\n");
      rest = lines.pop()!;
      for (const line of lines)
        if (line.includes(deliveryType)) {
          const entry = parse(line);
          const id = entry?.type === "custom_message" && isRecord(entry.details) ? entry.details.delivery_id : undefined;
          if (typeof id === "string" && ids.includes(id)) found.add(id);
        }
    }
    return found;
  } finally {
    closeSync(fd);
  }
}

export interface Item {
  /** Grows with the conversation. It is a place in the file, not a count. */
  seq: number;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
}
type Said = Omit<Item, "seq">;
function render(message: Record<string, unknown>): Said | undefined {
  const parts = Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }];
  const shown = parts.flatMap((part: unknown) => {
    if (!isRecord(part)) return [];
    if (part.type === "text") return typeof part.text === "string" && part.text !== "" ? [part.text] : [];
    if (part.type === "toolCall") return [`[calls ${String(part.name)} ${JSON.stringify(part.arguments ?? {})}]`];
    return part.type === "image" ? ["[image]"] : [];
  });
  if (message.role === "assistant" && typeof message.errorMessage === "string" && (message.stopReason === "error" || shown.length === 0)) shown.push(`[failed: ${message.errorMessage.slice(0, limits.readErrorChars)}]`);
  const content = shown.join("\n");
  if (message.role === "user" || message.role === "assistant") return { role: message.role, content };
  return message.role === "toolResult" ? { role: "tool", content: `[${String(message.toolName)}] ${content}` } : undefined;
}
function said(entry: Record<string, unknown>): Said | undefined {
  if (entry.type === "message") return isRecord(entry.message) ? render(entry.message) : undefined;
  if (entry.type === "custom_message") return { role: "system", content: plain(entry.content) };
  return entry.type === "compaction" ? { role: "system", content: `[conversation compacted] ${typeof entry.summary === "string" ? entry.summary : ""}` } : undefined;
}

const newline = 10;
async function piece(file: FileHandle, from: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(buffer, filled, length - filled, from + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}
/** The lines before `end`, the last one first, each with the place where it begins. */
async function* linesBackward(file: FileHandle, end: number): AsyncGenerator<{ at: number; line: Buffer }> {
  // What is known of a line whose beginning has not been read yet.
  let open: Buffer[] = [];
  for (let position = end; position > 0; ) {
    const length = Math.min(windowBytes, position);
    position -= length;
    const chunk = await piece(file, position, length);
    let stop = chunk.length;
    while (stop > 0) {
      const found = chunk.lastIndexOf(newline, stop - 1);
      if (found < 0) break;
      yield { at: position + found + 1, line: Buffer.concat([chunk.subarray(found + 1, stop), ...open]) };
      open = [];
      stop = found;
    }
    open.unshift(chunk.subarray(0, stop));
  }
  yield { at: 0, line: Buffer.concat(open) };
}
interface Step {
  at: number;
  bytes: number;
  id: string;
  parent: string | undefined;
  said: Said | undefined;
}
function step(at: number, line: Buffer): Step | undefined {
  const entry = line.length === 0 ? undefined : parse(line.toString("utf8"));
  if (typeof entry?.id !== "string" || entry.type === "session") return undefined;
  return { at, bytes: line.length, id: entry.id, parent: typeof entry.parentId === "string" ? entry.parentId : undefined, said: said(entry) };
}
/**
 * The conversation backward from `end`. It can have branches; what counts is the one that leads to the last entry, or to
 * the entry `wanted`. An entry always comes after the one it follows, so one pass is enough.
 */
async function* branch(file: FileHandle, end: number, wanted?: { id: string | undefined }): AsyncGenerator<Step> {
  let next = wanted;
  for await (const { at, line } of linesBackward(file, end)) {
    if (next && next.id === undefined) return;
    const found = step(at, line);
    if (!found || (next && next.id !== found.id)) continue;
    next = { id: found.parent };
    yield found;
  }
}

interface Place {
  way: "after" | "before";
  at: number;
  id: string;
}
const cursorOf = (way: Place["way"], { at, id }: Pick<Step, "at" | "id">) => Buffer.from(`${way}:${at}:${id}`).toString("base64url");
function placeOf(cursor: string): Place | Failure {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  const parts = /^(after|before):(\d{1,15}):(.+)$/.exec(text);
  if (parts) return { way: parts[1] as Place["way"], at: Number(parts[2]), id: parts[3]! };
  // Up to 2026.12.29-10 a cursor counted messages.
  return /^\d+:.+$/.test(text) ? stale() : fail("cursor_invalid", "This cursor was not issued here.");
}
const stale = () => fail("cursor_stale", "The conversation was rewound or rewritten since this cursor was issued.");
/** The entry a cursor names, when it is still there. */
async function anchorOf(file: FileHandle, size: number, { at, id }: Place): Promise<Step | undefined> {
  if (at >= size || (at > 0 && (await piece(file, at - 1, 1))[0] !== newline)) return undefined;
  const chunks: Buffer[] = [];
  for (let position = at; position < size; position += windowBytes) {
    const chunk = await piece(file, position, Math.min(windowBytes, size - position));
    const end = chunk.indexOf(newline);
    chunks.push(end < 0 ? chunk : chunk.subarray(0, end));
    if (end >= 0) break;
  }
  const found = step(at, Buffer.concat(chunks));
  return found?.id === id ? found : undefined;
}

export interface ReadOptions {
  cursor?: string | undefined;
  max_bytes?: number | undefined;
  /** Most messages of the part. */
  limit?: number | undefined;
  /** Begin with the first message instead of the last ones. */
  from_start?: boolean | undefined;
}
export interface Part {
  items: Item[];
  /** More is there in the direction of reading: later messages after a cursor or from the start, else earlier ones. */
  truncated: boolean;
  /** Leads to what comes after this part, now or later. */
  next_cursor?: string;
  /** Leads to what came before this part. */
  older_cursor?: string;
  reduced?: { limit: { requested: number; used: number } };
}
/** One bounded part of a conversation: its end, its beginning, or what lies after or before a cursor. */
export async function readTranscript(path: string, options: ReadOptions = {}): Promise<Outcome<Part>> {
  const { cursor, limit, from_start } = options;
  if (cursor !== undefined && from_start) return fail("invalid_arguments", "Give a cursor or from_start, not both. Nothing was read.", undefined, "Use from_start for the first part only and its next_cursor after that.");
  const budget = Math.min(options.max_bytes ?? limits.readDefaultBytes, limits.readMaxBytes);
  const reduced = limit !== undefined && limit > limits.readMostItems ? { reduced: { limit: { requested: limit, used: limits.readMostItems } } } : {};
  const place = cursor === undefined ? undefined : placeOf(cursor);
  if (place && "error" in place) return place;
  const forward = from_start === true || place?.way === "after";
  const most = Math.min(limit ?? (forward ? Infinity : limits.readTailItems), limits.readMostItems);

  const taken: { step: Step; content: string }[] = [];
  let used = 0;
  /** False when the part is full. The first message always fits, if need be cut. */
  function take(found: Step, { content: whole }: Said): boolean {
    let content = redactSecrets(whole).text;
    const size = Buffer.byteLength(content);
    if (taken.length > 0 && (used + size > budget || taken.length >= most)) return false;
    if (size > budget) content = `${Buffer.from(content).subarray(0, budget).toString("utf8")}\n[cut: ${size} bytes in all]`;
    taken.push({ step: found, content });
    used += size;
    return true;
  }
  const part = (more: boolean, earlier: boolean): Outcome<Part> => {
    const [first, last] = [taken[0]?.step, taken.at(-1)?.step];
    return {
      kind: "ok",
      items: taken.map(({ step: { at, said: { role } = { role: "system" as const } }, content }) => ({ seq: at, role, content })),
      truncated: more,
      ...(last ? { next_cursor: cursorOf("after", last) } : place?.way === "after" ? { next_cursor: cursor! } : {}),
      ...(first && earlier ? { older_cursor: cursorOf("before", first) } : {}),
      ...reduced,
    };
  };

  let file: FileHandle;
  try {
    file = await open(path, "r");
  } catch (error) {
    // A session that has not said anything yet has no file.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return place ? stale() : part(false, false);
  }
  try {
    const { size } = await file.stat();
    const anchor = place && (await anchorOf(file, size, place));
    if (place && !anchor) return stale();
    if (!forward) {
      const end = anchor?.at ?? size;
      let more = false;
      for await (const found of branch(file, end, anchor && { id: anchor.parent })) {
        // Much of a file can be pictures and abandoned branches. The rest is read when somebody asks for it.
        if (taken.length > 0 && end - found.at > limits.readScanBytes) more = true;
        if (more || (found.said && !take(found, found.said))) {
          more = true;
          break;
        }
      }
      taken.reverse();
      return part(more, more);
    }
    // Which entries belong to the conversation shows only from its end. Their texts are read again when they are due.
    const ahead: Pick<Step, "at" | "bytes">[] = [];
    let met = anchor === undefined;
    for await (const { at, bytes, id, said: words } of branch(file, size)) {
      if (anchor && at <= anchor.at) {
        met = id === anchor.id;
        break;
      }
      if (words) ahead.push({ at, bytes });
    }
    if (!met) return stale();
    let more = false;
    for (const { at, bytes } of ahead.reverse()) {
      const found = step(at, await piece(file, at, bytes));
      if (found?.said && !take(found, found.said)) {
        more = true;
        break;
      }
    }
    return part(more, anchor !== undefined);
  } finally {
    await file.close();
  }
}
