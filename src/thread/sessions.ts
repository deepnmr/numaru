// What the saved conversations tell: who a session is without reading all of it, and what was said in it.
import { closeSync, createReadStream, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { isRecord } from "../core/private-files.ts";
import { redactSecrets } from "../core/secrets.ts";
import { fail, type Outcome } from "./errors.ts";
import { normalName } from "./address.ts";
import { readDefaultBytes, readMaxBytes, readTailItems } from "./limits.ts";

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

/** Saved sessions with this id, else with this name in the given working folders (all of them without `roots`). */
export function findSaved(agentDir: string, address: string, roots: readonly string[] | undefined, idOnly = false): Saved[] {
  const top = join(agentDir, "sessions");
  const names = (dir: string): string[] => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  };
  const read = (file: string): Saved[] => {
    const facts = readFacts(file);
    return facts ? [{ ...facts, file }] : [];
  };
  const folders = names(top).filter((name) => name.startsWith("--"));
  const byId = folders.flatMap((folder) =>
    names(join(top, folder))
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
      names(join(top, folder))
        .filter((name) => name.endsWith(".jsonl"))
        .flatMap((name) => read(join(top, folder, name)))
        .filter(({ name }) => name !== null && normalName(name) === wanted),
    );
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
  seq: number;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
}
interface Node {
  parent: string | undefined;
  item?: Omit<Item, "seq">;
}
function render(message: Record<string, unknown>): Omit<Item, "seq"> | undefined {
  const parts = Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }];
  const content = parts
    .flatMap((part: unknown) => {
      if (!isRecord(part)) return [];
      if (part.type === "text") return typeof part.text === "string" && part.text !== "" ? [part.text] : [];
      if (part.type === "toolCall") return [`[calls ${String(part.name)} ${JSON.stringify(part.arguments ?? {})}]`];
      return part.type === "image" ? ["[image]"] : [];
    })
    .join("\n");
  if (message.role === "user") return { role: "user", content };
  if (message.role === "assistant") return { role: "assistant", content: content || (typeof message.errorMessage === "string" ? `[failed: ${message.errorMessage}]` : "") };
  return message.role === "toolResult" ? { role: "tool", content: `[${String(message.toolName)}] ${content}` } : undefined;
}

export type Transcript = Outcome<{ items: Item[]; truncated: boolean; next_cursor?: string }>;
/** One bounded part of a conversation: its end, or what follows a cursor. */
export async function readTranscript(file: string, options: { cursor?: string | undefined; max_bytes?: number | undefined } = {}): Promise<Transcript> {
  const budget = Math.min(options.max_bytes ?? readDefaultBytes, readMaxBytes);
  let from: { offset: number; anchor: string } | undefined;
  if (options.cursor !== undefined) {
    const parts = /^(\d+):(.+)$/.exec(Buffer.from(options.cursor, "base64url").toString("utf8"));
    if (!parts) return fail("cursor_invalid", "This cursor was not issued here.");
    from = { offset: Number(parts[1]), anchor: parts[2]! };
  }
  const nodes = new Map<string, Node>();
  let leaf: string | undefined;
  try {
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      const entry = parse(line);
      if (typeof entry?.id !== "string" || entry.type === "session") continue;
      const item =
        entry.type === "message" && isRecord(entry.message)
          ? render(entry.message)
          : entry.type === "custom_message"
            ? { role: "system" as const, content: plain(entry.content) }
            : entry.type === "compaction"
              ? { role: "system" as const, content: `[conversation compacted] ${typeof entry.summary === "string" ? entry.summary : ""}` }
              : undefined;
      nodes.set(entry.id, { parent: typeof entry.parentId === "string" ? entry.parentId : undefined, ...(item ? { item } : {}) });
      leaf = entry.id;
    }
  } catch (error) {
    // A session that has not said anything yet has no file.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  // A conversation can have branches; what counts is the one that leads to the last entry.
  const branch: { id: string; item: Omit<Item, "seq"> }[] = [];
  for (let id = leaf; id !== undefined; ) {
    const node: Node | undefined = nodes.get(id);
    nodes.delete(id);
    if (node?.item) branch.push({ id, item: node.item });
    id = node?.parent;
  }
  branch.reverse();
  if (from && branch[from.offset - 1]?.id !== from.anchor) return fail("cursor_stale", "The conversation was rewound since this cursor was issued.");
  const start = from?.offset ?? Math.max(0, branch.length - readTailItems);
  const items: Item[] = [];
  let used = 0;
  for (const { item } of branch.slice(start)) {
    let content = redactSecrets(item.content).text;
    const size = Buffer.byteLength(content);
    if (items.length > 0 && used + size > budget) break;
    if (size > budget) content = `${Buffer.from(content).subarray(0, budget).toString("utf8")}\n[cut: ${size} bytes in all]`;
    items.push({ seq: start + items.length + 1, role: item.role, content });
    used += size;
  }
  const end = start + items.length;
  const more = end < branch.length;
  return { kind: "ok", items, truncated: more, ...(more ? { next_cursor: Buffer.from(`${end}:${branch[end - 1]!.id}`).toString("base64url") } : {}) };
}
