// The session's side of following it live: what it says as it writes, the tools it calls, the questions it waits on, the
// end of each turn and its close, handed to every reader of the socket. A reader that is slow or gone costs the session
// nothing: each one has a bounded queue, and the session never waits for it.
import type { Api } from "../contract.ts";
import { isRecord } from "../core/private-files.ts";
import { redactSecrets } from "../core/secrets.ts";
import { Refused, Stream, type Info } from "./endpoint.ts";
import { maskQuestions, maskState } from "./follow-state.ts";
import * as limits from "./limits.ts";

export type Question = Info["waiting"][number];
export type FollowEvent =
  | ({ event: "state" } & Info)
  | { event: "turn_start"; turn_id: string }
  | { event: "text"; delta: string }
  | { event: "tool_start"; tool_call_id: string; name: string; args: string }
  | { event: "tool_end"; tool_call_id: string; name: string; is_error: boolean }
  /** What the session waits on now; `open` also counts questions of a terminal, which tell nothing more. */
  | { event: "waiting"; questions: Question[]; open: number }
  | { event: "turn_end"; turn_id: string; outcome: "completed" | "cancelled" | "failed" }
  /** Events the reader did not take in time are gone; told once for each run of them. */
  | { event: "overflow"; dropped: number }
  /** `reason` as the engine gave it: quit, or the process moved to another session (new, resume, fork, reload). */
  | { event: "closed"; reason: string };

/**
 * Events for one reader. At most `kept` wait; past that the oldest go and the reader's next event says how many, once for
 * each run of losses. It has one reader: a second one is refused at its first step, and the first one reads on.
 */
export function boundedQueue<E>(kept: number, overflow: (dropped: number) => E, onStop: () => void = () => {}) {
  const waiting: E[] = [];
  let dropped = 0;
  let reading = false;
  let ended = false;
  let stopped = false;
  let wake: (() => void) | undefined;
  const notify = () => {
    const next = wake;
    wake = undefined;
    next?.();
  };
  const stop = () => {
    if (stopped) return;
    stopped = ended = true;
    waiting.length = 0;
    dropped = 0;
    notify();
    onStop();
  };
  return {
    push(event: E): void {
      if (ended) return;
      waiting.push(event);
      if (waiting.length > kept) {
        waiting.shift();
        dropped++;
      }
      notify();
    },
    /** No more events come; what waits is still read. */
    end(): void {
      ended = true;
      notify();
    },
    stop,
    size: () => waiting.length,
    async *[Symbol.asyncIterator](): AsyncGenerator<E> {
      // Before the try, so that the refused second reader does not stop the first one.
      if (reading) throw new Error("This stream has one reader, and it is being read.");
      reading = true;
      try {
        for (;;) {
          if (dropped > 0) {
            const lost = dropped;
            dropped = 0;
            yield overflow(lost);
            continue;
          }
          if (waiting.length > 0) yield waiting.shift()!;
          else if (ended) return;
          else await new Promise<void>((done) => (wake = done));
        }
      } finally {
        stop();
      }
    },
  };
}

const longestHeld = 16 * 1024;
const keyBegin = /-----BEGIN (?:[A-Z ]{0,64}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;
const keyEnd = /-----END (?:[A-Z ]{0,64}PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;
const pendingName = /\b(?:Bearer\s+|Basic[ \t]+|aws_secret_access_key(?:[ \t]+|[ \t]*[=:][ \t]+))$/i;

/** Keep the last word, including Unicode URL credentials, and any introducer spanning preceding whitespace. */
export function safeCut(text: string): number {
  let cut = text.length;
  while (cut && !/\s/.test(text[cut - 1]!)) cut--;
  const word = text.slice(cut);
  const scheme = word.indexOf("://");
  for (let i = (scheme < 0 ? word.length : scheme) - 1; i >= 0; i--) {
    if (!/[\x21-\x7e]/.test(word[i]!)) {
      cut += i + 1;
      break;
    }
  }
  const prefix = text.slice(0, cut);
  const name = pendingName.exec(prefix);
  const header = /-----BEGIN [A-Z ]{0,85}$/.exec(prefix);
  const begin = keyBegin.exec(prefix);
  if (begin && !keyEnd.test(prefix.slice(begin.index))) return begin.index;
  return Math.min(name?.index ?? cut, header?.index ?? cut);
}

type Cursor = { skip: number; offset: number; needsLine: boolean };

/** A confirmed private key needs only footer lookbehind, never a buffer of the key itself. */
export function streamMasker(cursors: () => Iterable<Cursor> = () => []) {
  let held = "";
  let mode: "text" | "private-key" | "oversized" = "text";
  // Translate each join point in raw lookbehind to a position in the masked output.
  // A replacement spanning the join is new output; an unchanged prefix is not.
  const consume = (count: number, output: string) => {
    for (const cursor of cursors()) {
      if (!cursor.skip) continue;
      if (cursor.skip >= count) cursor.offset += output.length;
      else if (output) {
        const raw = held.slice(0, cursor.skip);
        const prior = output.startsWith(raw) ? raw : redactSecrets(raw).text;
        let common = 0;
        while (common < prior.length && prior[common] === output[common]) common++;
        cursor.offset += common;
      }
      cursor.skip = Math.max(0, cursor.skip - count);
    }
    held = held.slice(count);
    return output;
  };
  return {
    pending: () => held.length,
    push(delta: string): string {
      held += delta;
      let out = "";
      if (mode === "oversized") {
        const space = held.search(/\s/);
        if (space < 0) {
          consume(held.length - 32, "");
          return "";
        }
        // A discarded word can itself end in an introducer for a multi-word secret.
        const starter = /(?:-----BEGIN|\b(?:Bearer|Basic|aws_secret_access_key[=:]?))$/i.exec(held.slice(0, space));
        consume(starter?.index ?? space, "");
        mode = "text";
      }
      for (;;) {
        if (mode === "private-key") {
          const end = keyEnd.exec(held);
          if (!end) {
            consume(Math.max(0, held.length - 96), ""); // Longest possible split footer, including the 64-character label.
            return out;
          }
          consume(end.index + end[0].length, "");
          mode = "text";
        }
        const begin = keyBegin.exec(held);
        if (!begin) break;
        out += consume(begin.index, redactSecrets(held.slice(0, begin.index)).text);
        out += consume(begin[0].length, "[masked:private-key]");
        mode = "private-key";
      }
      const cut = safeCut(held);
      out += consume(cut, redactSecrets(held.slice(0, cut)).text);
      // Compact unbounded separators without losing the assignment or authorization context.
      if (held.length > longestHeld) {
        for (const cursor of cursors()) cursor.skip = held.slice(0, cursor.skip).replace(/\s+/g, " ").length;
        held = held.replace(/\s+/g, " ");
      }
      if (held.length > longestHeld) {
        out += "[masked:oversized]";
        consume(held.length - 32, "");
        mode = "oversized";
      }
      return out;
    },
    flush(): string {
      const out = consume(held.length, mode === "text" ? redactSecrets(held).text : "");
      mode = "text";
      return out;
    },
  };
}

export function briefArgs(args: unknown): string {
  const fields = isRecord(args) ? ["command", "path", "file_path", "pattern", "query", "url", "thread", "name", "prompt"].map((key) => args[key]) : [];
  const main = typeof args === "string" ? args : (fields.find((value): value is string => typeof value === "string") ?? JSON.stringify(args ?? {}));
  const line = redactSecrets(main.replace(/\s+/g, " ").trim()).text;
  const chars = [...line];
  return chars.length > limits.followArgsChars ? `${chars.slice(0, limits.followArgsChars - 1).join("")}…` : line;
}
export { maskQuestions };

type Queue = ReturnType<typeof boundedQueue<FollowEvent>>;
export function createWatchers(api: Api) {
  const readers = new Map<Queue, Cursor>();
  const publish = (event: FollowEvent) => {
    for (const reader of readers.keys()) reader.push(event);
  };
  const masker = streamMasker(() => readers.values());
  let block: string | undefined;
  const text = (delta: string) => {
    for (const [reader, cursor] of readers) {
      const visible = delta.slice(cursor.offset);
      cursor.offset = 0;
      if (!visible) continue;
      cursor.needsLine = !visible.endsWith("\n");
      const chars = [...visible];
      for (let at = 0; at < chars.length; at += limits.followTextChars) reader.push({ event: "text", delta: chars.slice(at, at + limits.followTextChars).join("") });
    }
  };
  const flush = () => text(masker.flush());
  let waiting = "";

  // The layer API of the engine streams these, though the contract of numaru does not name them yet.
  const on = api.on as unknown as (name: string, handler: (event: Record<string, unknown>) => void) => void;
  on("message_update", ({ assistantMessageEvent: update }) => {
    if (!isRecord(update)) return;
    if (update.type === "text_end") return flush();
    if (update.type !== "text_delta" || typeof update.delta !== "string") return;
    const key = String(update.contentIndex);
    if (block !== key) {
      flush();
      // Another block of text never runs into the one before it.
      for (const [reader, cursor] of readers) {
        if (cursor.needsLine) reader.push({ event: "text", delta: "\n" });
        cursor.needsLine = false;
      }
      block = key;
    }
    text(masker.push(update.delta));
  });
  api.on("message_end", ({ message }) => {
    if (message.role !== "assistant") return;
    flush();
    block = undefined;
  });
  api.on("tool_execution_start", ({ toolCallId, toolName, args }) => {
    flush();
    if (readers.size > 0) publish({ event: "tool_start", tool_call_id: toolCallId, name: toolName, args: briefArgs(args) });
  });
  api.on("tool_execution_end", ({ toolCallId, toolName, isError }) => publish({ event: "tool_end", tool_call_id: toolCallId, name: toolName, is_error: isError }));

  return {
    /** A new reader: the state of the session comes first, then everything as it happens. */
    open(state: Info): Stream {
      if (readers.size >= limits.followersMost) throw new Refused("too_many_followers");
      const reader: Queue = boundedQueue(limits.followKept, (dropped) => ({ event: "overflow", dropped }), () => readers.delete(reader));
      readers.set(reader, { skip: masker.pending(), offset: 0, needsLine: false });
      return new Stream({ event: "state", ...maskState(state) }, reader, reader.stop);
    },
    turnStarted(turn_id: string): void {
      masker.flush();
      block = undefined;
      for (const cursor of readers.values()) Object.assign(cursor, { skip: 0, offset: 0, needsLine: false });
      publish({ event: "turn_start", turn_id });
    },
    turnEnded(turn_id: string, outcome: "completed" | "cancelled" | "failed"): void {
      flush();
      publish({ event: "turn_end", turn_id, outcome });
    },
    waiting(questions: readonly Question[], open: number): void {
      const masked = maskQuestions(questions);
      const now = JSON.stringify([masked, open]);
      if (now === waiting) return;
      waiting = now;
      publish({ event: "waiting", questions: masked, open });
    },
    /** The session leaves this process: every reader is told, and its stream ends after what waits. */
    close(reason: string): void {
      flush();
      publish({ event: "closed", reason });
      for (const reader of readers.keys()) reader.end();
      readers.clear();
      waiting = "";
    },
    readers: () => readers.size,
  };
}
export type Watchers = ReturnType<typeof createWatchers>;
