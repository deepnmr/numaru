// The record of each conversation that the background jobs read: taken from the saved session, masked and shortened,
// with a mark of how far it has been worked through.
import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { withLockSync } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, writePrivateFile } from "../core/private-files.ts";
import { maskSecrets } from "./files.ts";
import { attributed, textOf, type Attribute, type Origin, type Sender } from "./origin.ts";

export const maxPayload = 131_072;
const maxArguments = 300;
const maxResult = 4096;

export interface Row {
  kind: "user" | "assistant" | "reasoning" | "error" | "tool_call";
  text?: string;
  name?: string;
  arguments?: string;
  result?: string;
  ok?: boolean;
  at: string;
  /** Unique per row. */
  line: string;
  /** Message the row belongs to. */
  message: string;
  /** Who wrote a row of kind "user". Rows of earlier versions have none, which counts as unknown. */
  origin?: Origin;
  sender?: Sender;
}
export interface Mark {
  /** Rows up to this one were reflected on. */
  reflected: number;
  reflectedSteps: number;
  pendingCompaction: boolean;
  failures: number;
  nextAt: string | undefined;
  startedAt: string | undefined;
  succeededAt: string | undefined;
  /** The transcript was removed after it lay idle; `through` is the last row reflected on then. */
  pruned?: { at: string; through: string | undefined } | undefined;
}
/** A part of a conversation handed to a job. */
export interface Window {
  conversation: string;
  from: number;
  to: number;
  rows: Row[];
  backlogRemaining: number;
}

export function shorten(text: string, limit = maxResult): string {
  if (text.length <= limit) return text;
  const head = Math.ceil((limit * 3) / 4);
  return `${text.slice(0, head)}\n[${text.length - limit} characters left out]\n${text.slice(text.length - (limit - head))}`;
}

/** Follows a session file as it grows. Only the current branch counts, as the model sees it. */
export class SessionFile {
  private path = "";
  private offset = 0;
  private entries = new Map<string, { parent: string | undefined; type: string; kept: string | undefined; rows: Row[]; result?: { call: string; text: string; ok: boolean } }>();
  private last: string | undefined;
  private attribute: Attribute;
  /** Without `attribute`, as for the file of another session, nobody is proven to have written anything. */
  constructor(attribute: Attribute = () => undefined) {
    this.attribute = attribute;
  }

  private follow(path: string): void {
    if (path !== this.path) {
      this.path = path;
      this.offset = 0;
      this.entries.clear();
      this.last = undefined;
    }
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      return;
    }
    try {
      const { size } = fstatSync(fd);
      if (size < this.offset) {
        // Rewritten from the start.
        this.offset = 0;
        this.entries.clear();
      }
      const buffer = Buffer.alloc(size - this.offset);
      readSync(fd, buffer, 0, buffer.length, this.offset);
      const end = buffer.lastIndexOf(10) + 1;
      this.offset += end;
      for (const line of buffer.subarray(0, end).toString("utf8").split("\n")) this.add(line);
    } finally {
      closeSync(fd);
    }
  }
  private add(line: string): void {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.type === "session") return;
    this.last = entry.id;
    const at = typeof entry.timestamp === "string" ? entry.timestamp : new Date().toISOString();
    const id = entry.id;
    const row = (kind: Row["kind"], line: string, more: Partial<Row>): Row => ({ kind, at, line: `${id}:${line}`, message: id, ...more });
    const record = {
      parent: typeof entry.parentId === "string" ? entry.parentId : undefined,
      type: String(entry.type),
      kept: typeof entry.firstKeptEntryId === "string" ? entry.firstKeptEntryId : undefined,
      rows: [] as Row[],
    };
    this.entries.set(id, record);
    if (entry.type !== "message" || !isRecord(entry.message)) return;
    const { role, content, errorMessage, toolCallId, isError, timestamp } = entry.message;
    const plain = textOf(content);
    const text = maskSecrets(plain);
    if (role === "user" && text.trim()) {
      const { origin, sender, typed } = attributed(plain, this.attribute(timestamp, plain));
      record.rows.push(row("user", "user", { text: typed === undefined ? text : maskSecrets(typed), origin, ...(sender ? { sender: { id: maskSecrets(sender.id) } } : {}) }));
    }
    if (role === "toolResult" && typeof toolCallId === "string")
      Object.assign(record, { result: { call: toolCallId, text: shorten(text), ok: isError !== true } });
    if (role !== "assistant") return;
    if (text.trim()) record.rows.push(row("assistant", "assistant", { text }));
    for (const [i, part] of (Array.isArray(content) ? (content as unknown[]) : []).entries()) {
      if (!isRecord(part)) continue;
      if (part.type === "thinking" && typeof part.thinking === "string" && part.thinking.trim())
        record.rows.push(row("reasoning", `reasoning:${i}`, { text: part.redacted === true ? "[hidden]" : maskSecrets(part.thinking) }));
      if (part.type === "toolCall" && typeof part.id === "string")
        record.rows.push(
          row("tool_call", `tool:${part.id}`, { name: String(part.name), arguments: maskSecrets(JSON.stringify(part.arguments ?? {}, (key, value: unknown) => key === "user_quote" ? undefined : value)).slice(0, maxArguments) }),
        );
    }
    if (typeof errorMessage === "string" && errorMessage.trim()) record.rows.push(row("error", "error", { text: maskSecrets(errorMessage).slice(0, maxResult) }));
  }

  private branch(path: string): string[] {
    this.follow(path);
    const ids: string[] = [];
    for (let id = this.last; id !== undefined && ids.length <= this.entries.size; id = this.entries.get(id)?.parent) ids.push(id);
    return ids.reverse();
  }
  rows(path: string): Row[] {
    const branch = this.branch(path).flatMap((id) => this.entries.get(id) ?? []);
    const results = new Map(branch.flatMap(({ result }) => (result ? [[result.call, result] as const] : [])));
    return branch.flatMap(({ rows }) =>
      rows.map((row) => {
        const result = row.kind === "tool_call" ? results.get(row.line.slice(row.line.indexOf(":tool:") + 6)) : undefined;
        return result ? { ...row, result: result.text, ok: result.ok } : row;
      }),
    );
  }
  /** Messages the latest compaction took out of the model's view. */
  compacted(path: string): number {
    const branch = this.branch(path);
    const at = branch.findLastIndex((id) => this.entries.get(id)?.type === "compaction");
    if (at < 0) return 0;
    const kept = branch.indexOf(this.entries.get(branch[at]!)?.kept ?? "");
    return branch.slice(0, kept < 0 ? at : kept).filter((id) => this.entries.get(id)?.type === "message").length;
  }
}

/** Rows that carry a message in words; only such a row can end a window. */
export const spoken = (row: Row | undefined): boolean => (row?.kind === "user" || row?.kind === "assistant") && Boolean(row.text?.trim());
export const rowBytes = (row: Row) => Buffer.byteLength(JSON.stringify(row)) + 1;
const steps = (rows: readonly Row[]) => rows.filter((row) => row.kind === "assistant" && row.text?.trim()).length;
const startMark: Mark = { reflected: 0, reflectedSteps: 0, pendingCompaction: false, failures: 0, nextAt: undefined, startedAt: undefined, succeededAt: undefined };

export class Journal {
  conversation: string;
  dir: string;
  private cache: { size: number; rows: Row[] } | undefined;
  constructor(runtime: string, conversation: string) {
    this.conversation = conversation;
    this.dir = join(runtime, "transcripts", conversation.replace(/[^A-Za-z0-9._-]/g, "_"));
  }
  private get file() {
    return join(this.dir, "transcript.jsonl");
  }
  locked<T>(change: () => T): T {
    ensurePrivateDir(this.dir);
    return withLockSync(join(this.dir, "lock"), change, { waitMs: 5000 });
  }
  get transcript(): string {
    return this.file;
  }
  rows(): Row[] {
    let size: number;
    try {
      ({ size } = statSync(this.file));
    } catch {
      return [];
    }
    if (this.cache?.size !== size)
      this.cache = {
        size,
        rows: readFileSync(this.file, "utf8")
          .split("\n")
          .flatMap((line) => {
            try {
              const row: unknown = JSON.parse(line);
              return isRecord(row) && typeof row.kind === "string" && typeof row.line === "string" && typeof row.message === "string" ? [row as unknown as Row] : [];
            } catch {
              // The line of a write that was cut off.
              return [];
            }
          }),
      };
    return this.cache.rows;
  }
  /**
   * Adds the rows that are not there yet. A conversation without any row leaves no folder behind. A transcript that
   * was removed comes back whole from the session, and the mark is set again behind the row reflected on last.
   */
  add(rows: readonly Row[]): number {
    if (rows.length === 0) return 0;
    return this.locked(() => {
      const before = this.rows();
      const known = new Set(before.map((row) => row.line));
      const fresh = rows.filter((row) => !known.has(row.line));
      if (fresh.length > 0) appendFileSync(this.file, fresh.map((row) => `${JSON.stringify(row)}\n`).join(""), { mode: 0o600 });
      const { pruned } = this.mark();
      if (pruned && before.length === 0 && fresh.length > 0) {
        const all = this.rows();
        // A row not on this branch any more: everything counts as new, as it would without the removal.
        const reflected = pruned.through === undefined ? 0 : all.findLastIndex((row) => row.line === pruned.through) + 1;
        this.writeMark({ pruned: undefined, reflected, reflectedSteps: steps(all.slice(0, reflected)) });
      }
      return fresh.length;
    });
  }
  mark(): Mark {
    try {
      const saved: unknown = JSON.parse(readFileSync(join(this.dir, "state.json"), "utf8"));
      return isRecord(saved) ? { ...startMark, ...saved } : { ...startMark };
    } catch {
      return { ...startMark };
    }
  }
  setMark(change: Partial<Mark>): void {
    this.locked(() => this.writeMark(change));
  }
  /** Inside `locked` only. */
  writeMark(change: Partial<Mark>): void {
    writePrivateFile(join(this.dir, "state.json"), `${JSON.stringify({ ...this.mark(), ...change })}\n`);
  }
  /** Answers of the agent, and bytes, that no reflection has seen. */
  backlog(): { steps: number; bytes: number } {
    const rows = this.rows().slice(this.mark().reflected);
    return { steps: steps(rows), bytes: rows.reduce((sum, row) => sum + rowBytes(row), 0) };
  }
  /** The oldest rows not reflected on, as many as fit, always ending with a complete message. */
  window(maxBytes = maxPayload): Window | undefined {
    const rows = this.rows();
    const from = this.mark().reflected;
    let bytes = 0;
    let to = 0;
    for (let at = from; at < rows.length; ) {
      let next = at;
      let size = 0;
      while (next < rows.length && rows[next]!.message === rows[at]!.message) size += rowBytes(rows[next++]!);
      // The first message always goes, or a very long one would block the rest for good.
      if (bytes + size > maxBytes && to > 0) break;
      bytes += size;
      if (rows.slice(at, next).some(spoken)) to = next;
      at = next;
      if (at === rows.length && to > 0) to = at;
    }
    if (to === 0) return undefined;
    return { conversation: this.conversation, from, to, rows: rows.slice(from, to), backlogRemaining: rows.length - to };
  }
  finish(window: Pick<Window, "to">): void {
    const reflected = Math.max(this.mark().reflected, window.to);
    this.setMark({ reflected, reflectedSteps: steps(this.rows().slice(0, reflected)), succeededAt: new Date().toISOString(), failures: 0, nextAt: undefined });
  }
  /** Automatic runs wait after a failure: five seconds, doubling up to five minutes. */
  failed(now = Date.now()): void {
    const failures = this.mark().failures + 1;
    this.setMark({ failures, nextAt: new Date(now + Math.min(300_000, 5000 * 2 ** (failures - 1))).toISOString() });
  }
}

export const conversations = (runtime: string): string[] => {
  const dir = join(runtime, "transcripts");
  return existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : [];
};
