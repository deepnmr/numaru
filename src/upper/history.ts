import { createReadStream } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { textResult, type Shared, type Tool } from "../contract.ts";
import { redactSecrets } from "../core/secrets.ts";
import type { GuardService } from "../services.ts";

interface Row {
  id: string;
  cwd: string;
  start: string;
  last: string;
  messages: number;
  file: string;
}
interface Message {
  time: string;
  role: string;
  text: string;
}
const inside = (root: string, file: string) => {
  const path = relative(root, file);
  return path !== ".." && !path.startsWith("../") && !isAbsolute(path);
};

class FileState {
  lines = 0;
  ambiguous = false;
  failed = false;

  skip(line: string) {
    this.lines++;
    // The writer puts type first; a bounded prefix cannot detect duplicate type keys.
    if (!/^\{"type":"(message|thinking_level_change|model_change|usage|compaction|branch_summary|custom|custom_message|context_edit|label|session_info)"/.test(line.slice(0, 48)))
      this.ambiguous = true;
  }
}

function parseRecord(line: string, state: FileState): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    state.skip(line);
  }
  return undefined;
}

class HistoryTimeout extends Error {}

async function* records(
  file: string,
  deadline: number,
  state: FileState,
): AsyncGenerator<Record<string, unknown>> {
  const stream = createReadStream(file, { encoding: "utf8", highWaterMark: 32768 });
  let pending = "";
  let bytes = 0;
  let total = 0;
  try {
    for await (const chunk of stream) {
      if (Date.now() > deadline)
        throw new HistoryTimeout("Session history time limit exceeded");
      const part = chunk as string;
      total += Buffer.byteLength(part);
      if (total > 32 * 1024 * 1024) {
        state.failed = true;
        return;
      }
      let start = 0;
      while (start < part.length) {
        const end = part.indexOf("\n", start);
        // Once over budget, discard through the newline without accumulating.
        if (bytes <= 1024 * 1024) {
          const piece = part.slice(start, end === -1 ? part.length : end);
          bytes += Buffer.byteLength(piece);
          if (bytes > 1024 * 1024) {
            state.skip(pending);
            pending = "";
          } else pending += piece;
        }
        if (end === -1) break;
        const record = pending && parseRecord(pending, state);
        if (record) yield record;
        pending = "";
        bytes = 0;
        start = end + 1;
      }
    }
    const last = pending && parseRecord(pending, state);
    if (last) yield last;
  } catch (error) {
    if (error instanceof HistoryTimeout) throw error;
    state.failed = true;
  } finally {
    stream.destroy();
  }
}

function message(
  record: Record<string, unknown>,
  redact: (text: string) => string = (text) => redactSecrets(text).text,
): Message | undefined {
  if (
    record.type !== "message" ||
    typeof record.message !== "object" ||
    record.message === null
  )
    return undefined;
  const data = record.message as Record<string, unknown>;
  const role = data.role;
  if (role !== "user" && role !== "assistant" && role !== "toolResult")
    return undefined;
  const content = data.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter(
              (part: unknown): part is { type: "text"; text: string } =>
                typeof part === "object" &&
                part !== null &&
                (part as { type?: unknown }).type === "text" &&
                typeof (part as { text?: unknown }).text === "string",
            )
            .map((part) => part.text)
            .join("\n")
        : "";
  return {
    time: typeof record.timestamp === "string" ? record.timestamp : "",
    role,
    text:
      role === "toolResult"
        ? `[tool ${(typeof data.toolName === "string" ? data.toolName : "unknown")
            .replace(/[^a-zA-Z0-9_.:-]/g, "")
            .slice(0, 80)}: ${Buffer.byteLength(text)} bytes]`
        : redact(text).slice(0, 20000),
  };
}

const notFound = "Session not found in this product's sessions folder";
const outside = "Session path is outside this product's sessions folder";

async function files(root: string, deadline: number, skipped: Set<string>): Promise<string[]> {
  const found: string[] = [];
  let candidates = 0;
  async function walk(dir: string) {
    for await (const entry of await opendir(dir)) {
      if (Date.now() > deadline || candidates >= 1000)
        throw new Error("Session history scan limit exceeded");
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      const directory = entry.isDirectory();
      if (!directory && !(entry.isFile() && entry.name.endsWith(".jsonl"))) continue;
      if (!directory) candidates++;
      const target = await realpath(path).catch(() => undefined);
      if (!target) {
        skipped.add(path);
        continue;
      }
      if (!inside(root, target)) throw new Error(outside);
      if (!directory) found.push(target);
      else {
        try {
          await walk(target);
        } catch (error) {
          if (!(error instanceof Error && "code" in error)) throw error;
          skipped.add(target);
        }
      }
    }
  }
  await walk(root);
  return found;
}

// The current workspace is already a physical absolute path. Never resolve a
// historical link or relative path against today's filesystem or process cwd.
function sameWorkspace(recorded: string, workspace: string): boolean {
  return recorded === workspace;
}

export function historyTool(shared: Shared): Tool {
  return {
    name: "session_history",
    description:
      "List, read or search this product's stored sessions. Tool results are summarized and secrets masked. Damaged records or records whose workspace cannot be verified may be omitted.",
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["list", "read", "search"] },
        session: { type: "string", minLength: 1, maxLength: 4096 },
        query: { type: "string", minLength: 1, maxLength: 256 },
        from: { type: "integer", minimum: 0, maximum: 1000000 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        crossWorkspace: { type: "boolean", default: false },
      },
      required: ["op"],
      additionalProperties: false,
    },
    async execute(args, context) {
      const skipped = { lines: 0, files: new Set<string>() };
      const redact = (text: string) =>
        shared.hasService("guard")
          ? shared.service<GuardService>("guard").redact(text).text
          : redactSecrets(text).text;
      try {
        if (
          args.crossWorkspace === true &&
          (!context.ui.hasUI ||
            !(await context.ui.confirm(
              "Session history",
              "Read stored conversations from other workspaces?",
            )))
        )
          return textResult(
            "Cross-workspace history requires user approval.",
            undefined,
            true,
          );
        const workspace = await realpath(context.cwd);
        const expected = resolve(shared.agentDir(), "sessions");
        let root: string;
        try {
          if ((await lstat(expected)).isSymbolicLink())
            throw new Error("Session folder must not be a symbolic link");
          root = await realpath(expected);
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code === "ENOENT" &&
            args.op !== "read"
          )
            return textResult("[]", []);
          throw error;
        }
        const deadline = Date.now() + 5000;
        const limit = Math.min(100, Math.max(1, Number(args.limit ?? 20)));
        let rows: Row[] = [];
        const approved = args.crossWorkspace === true;
        const unavailable = approved ? skipped.files : new Set<string>();
        const paths = await files(root, deadline, unavailable);
        const counts = new Map<string, number>();
        for (const file of paths) {
          const row: Row = {
            id: "",
            cwd: "",
            start: "",
            last: "",
            messages: 0,
            file,
          };
          let seenHeader = false;
          const state = new FileState();
          for await (const record of records(file, deadline, state)) {
            if (record.type === "session") {
              if (!seenHeader) {
                if (typeof record.id === "string") row.id = record.id;
                if (typeof record.cwd === "string") row.cwd = record.cwd;
                if (typeof record.timestamp === "string") row.start = record.timestamp;
                seenHeader = true;
              } else if (record.cwd !== row.cwd) {
                // A later header cannot claim earlier messages for another workspace.
                row.cwd = "";
              }
            }
            if (typeof record.timestamp === "string")
              row.last = record.timestamp;
            if (message(record)) row.messages++;
          }
          if (state.failed) {
            unavailable.add(file);
            if (approved) skipped.lines += state.lines;
            continue;
          }
          if (state.ambiguous) row.cwd = "";
          if (!approved && !sameWorkspace(row.cwd, workspace)) continue;
          skipped.lines += state.lines;
          if (!row.id && !approved) continue;
          counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
          rows.push(row);
        }
        // Assign names across the visible set before narrowing by path.
        for (const row of rows) {
          if (!row.id || row.id.startsWith("file:") || counts.get(row.id) !== 1)
            row.id = "file:" + relative(root, row.file);
        }
        const session = typeof args.session === "string" ? args.session : "";
        const explicit = session.startsWith("file:");
        const pathLike = isAbsolute(session) || session.includes("/") ||
          session.includes("\\") || session === "..";
        if (explicit || (pathLike && !counts.has(session))) {
          const path = explicit ? session.slice(5) : session;
          if (explicit && isAbsolute(path)) throw new Error(outside);
          const requested = resolve(root, path);
          if (!inside(root, requested)) throw new Error(outside);
          const target = await realpath(requested).catch(() => undefined);
          if (target && !inside(root, target)) throw new Error(outside);
          rows = rows.filter(row => row.file === target);
        } else if (pathLike || args.op === "read") {
          rows = rows.filter(row => row.id === session);
        }
        rows.sort((a, b) => b.last.localeCompare(a.last));
        let result: unknown;
        if (args.op === "list")
          result = rows.slice(0, limit).map(({ file: _file, ...row }) => row);
        else if (args.op === "read") {
          if (typeof args.session !== "string")
            throw new Error("read requires session");
          const selected = rows[0];
          if (!selected) throw new Error(notFound);
          const messages: Message[] = [];
          let index = 0;
          const state = new FileState();
          for await (const record of records(selected.file, deadline, state)) {
            const item = message(record, redact);
            if (item && index++ >= Number(args.from ?? 0)) messages.push(item);
            if (messages.length >= limit) break;
          }
          if (state.failed) {
            unavailable.add(selected.file);
            throw new Error(notFound);
          }
          result = { session: selected.id, from: args.from ?? 0, messages };
        } else if (args.op === "search") {
          if (typeof args.query !== "string" || args.query.trim() === "")
            throw new Error("search requires query");
          const hits: {
            session: string;
            time: string;
            role: string;
            excerpt: string;
          }[] = [];
          for (const row of rows) {
            const previous = hits.length;
            const state = new FileState();
            for await (const record of records(row.file, deadline, state)) {
              const item = message(record, redact);
              if (!item || item.role === "toolResult") continue;
              const index = item.text
                .toLowerCase()
                .indexOf(args.query.toLowerCase());
              if (index !== -1)
                hits.push({
                  session: row.id,
                  time: item.time,
                  role: item.role,
                  excerpt: item.text.slice(
                    Math.max(0, index - 80),
                    index + 200,
                  ),
                });
              if (hits.length >= limit) break;
            }
            if (state.failed) {
              unavailable.add(row.file);
              hits.length = previous;
            }
            if (hits.length >= limit) break;
          }
          result = hits;
        } else throw new Error("Unknown history operation");
        const text = redact(JSON.stringify(result));
        return textResult(text, JSON.parse(text) as unknown);
      } catch (error) {
        return textResult(
          redact(error instanceof Error && !("code" in error) ? error.message : "Session history failed"),
          undefined,
          true,
        );
      } finally {
        if (skipped.lines || skipped.files.size) {
          const warning = `Session history skipped ${skipped.lines} line(s) and ${skipped.files.size} file(s).`;
          context.update(warning);
          context.ui.notify(warning, "warning");
        }
      }
    },
  };
}
