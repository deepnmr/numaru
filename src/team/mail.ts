// Mailboxes of a team. A message is a file; its name says how far it got:
//   <id>.json            unread
//   .delivering-<id>.json handed to the receiver, not yet seen in the receiver's session
//   processed/<id>.json  seen there. This folder is what keeps a message from arriving twice.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Session } from "../contract.ts";
import { withLock } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { TeamError, type TeamMessage } from "./types.ts";

export const bodyBytes = 32 * 1024;
export const unreadBytes = 256 * 1024;
/** The engine cuts a session message at 65536 characters. */
const injectionChars = 60_000;
export const mailEntry = "team-message";

const boxDir = (team: string, receiver: string) => join(team, "inbox", receiver);
const pendingName = /^(?:\.delivering-)?([0-9a-f-]{36})\.json$/;
const move = (from: string, to: string) => {
  try {
    renameSync(from, to);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};

/** Puts a message into every mailbox named, one after the other. */
export async function post(team: string, message: TeamMessage, receivers: readonly string[]): Promise<void> {
  if (Buffer.byteLength(message.body) > bodyBytes) throw new TeamError("PAYLOAD_TOO_LARGE", "The message is larger than 32 KB. Write it to a file and send the path.");
  const text = `${JSON.stringify(message)}\n`;
  for (const receiver of receivers) {
    const dir = ensurePrivateDir(boxDir(team, receiver));
    await withLock(
      join(dir, ".lock"),
      () => {
        const waiting = readdirSync(dir).filter((name) => pendingName.test(name));
        const size = waiting.reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
        if (size + Buffer.byteLength(text) > unreadBytes) throw new TeamError("RECIPIENT_BACKPRESSURE", `The mailbox of ${receiver} is full. Wait until it has read its messages.`);
        writePrivateFile(join(dir, `${message.id}.json`), text);
      },
      { waitMs: 15_000 },
    );
  }
}

const attribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("'", "&apos;");

export function envelope(message: TeamMessage): string {
  const parts = [
    `from="${attribute(message.from)}"`,
    `messageId="${message.id}"`,
    `kind="${message.kind}"`,
    `timestamp="${message.timestamp}"`,
    ...(message.summary ? [`summary="${attribute(message.summary)}"`] : []),
  ];
  // The text of a member must not be able to close its own envelope and speak as somebody else.
  return `<peer_message ${parts.join(" ")}>\n${message.body.replaceAll("</peer_message", "&lt;/peer_message").replaceAll("<peer_message", "&lt;peer_message")}\n</peer_message>`;
}

/** Ids of the messages that a session holds. The session file is read once; later looks read only what was added. */
export function createSeen(session: () => Pick<Session, "file" | "messages">) {
  const ids = new Set<string>();
  let path = "";
  let offset = 0;
  let rest = "";
  const note = (text: string) => {
    if (text.includes("<peer_message ")) for (const match of text.matchAll(/messageId=\\?"([0-9a-f-]{36})/g)) ids.add(match[1]!);
  };
  return {
    has(id: string): boolean {
      if (ids.has(id)) return true;
      const source = session();
      const current = source.file();
      if (current && existsSync(current)) {
        const fd = openSync(current, "r");
        try {
          const { size } = fstatSync(fd);
          if (current !== path || size < offset) {
            path = current;
            offset = 0;
            rest = "";
          }
          const buffer = Buffer.alloc(Math.min(1024 * 1024, Math.max(0, size - offset)));
          while (offset < size) {
            const count = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
            if (count === 0) break;
            offset += count;
            const lines = (rest + buffer.toString("latin1", 0, count)).split("\n");
            rest = lines.pop()!;
            // Only what was delivered counts, not a tool result or an answer that quotes it.
            for (const line of lines) if (line.includes('"custom_message"')) note(line);
          }
        } finally {
          closeSync(fd);
        }
      }
      if (!ids.has(id)) for (const message of source.messages()) if (message.role === "custom") note(message.text);
      return ids.has(id);
    },
  };
}

export interface MailboxOptions {
  team: string;
  receiver: string;
  /** Hands text to the session. It may arrive only after the running tool has ended. */
  inject(text: string): void;
  /** True when the session holds the message with this id. */
  seen(id: string): boolean;
  delivered?(message: TeamMessage): void;
}

/** The receiving end. Only the session a mailbox belongs to may run it. */
export function createMailbox({ team, receiver, inject, seen, delivered }: MailboxOptions) {
  const dir = boxDir(team, receiver);
  const handed = new Map<string, TeamMessage>();
  let busy = false;
  const read = (name: string): TeamMessage | undefined => {
    try {
      const value = readJsonFile(join(dir, name));
      return isRecord(value) && typeof value.id === "string" && typeof value.body === "string" && typeof value.from === "string" ? (value as unknown as TeamMessage) : undefined;
    } catch {
      return undefined;
    }
  };
  const reserved = (id: string) => join(dir, `.delivering-${id}.json`);
  const processed = (id: string) => join(ensurePrivateDir(join(dir, "processed")), `${id}.json`);
  const commit = (message: TeamMessage) => {
    handed.delete(message.id);
    if (move(reserved(message.id), processed(message.id))) delivered?.(message);
  };
  async function poll(): Promise<void> {
    if (busy) return;
    // An idle member may still poll while the lead removes the team. Even a
    // temporary reader lock can make rmdir fail. Re-read under lock for delivery.
    try {
      const names = readdirSync(dir);
      if (handed.size === 0 && !names.some((name) => pendingName.test(name))) return;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    busy = true;
    try {
      await withLock(
        join(dir, ".reader.lock"),
        () => {
          for (const message of [...handed.values()]) if (seen(message.id)) commit(message);
          const names = readdirSync(dir).filter((name) => pendingName.test(name));
          // Handed over by a process that is gone: seen means done, otherwise it is unread again.
          for (const name of names) {
            const id = pendingName.exec(name)![1]!;
            if (!name.startsWith(".") || handed.has(id)) continue;
            if (seen(id)) {
              const message = read(name);
              if (message) commit(message);
              else move(reserved(id), processed(id));
            } else move(reserved(id), join(dir, `${id}.json`));
          }
          const unread: TeamMessage[] = [];
          for (const name of readdirSync(dir)) {
            if (name.startsWith(".") || !pendingName.test(name)) continue;
            const id = pendingName.exec(name)![1]!;
            const message = read(name);
            if (existsSync(join(dir, "processed", `${id}.json`)) || !message) move(join(dir, name), processed(id));
            else if (!handed.has(id)) unread.push(message);
          }
          unread.sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : 1));
          let text = "";
          const flush = () => {
            if (text) inject(text);
            text = "";
          };
          for (const message of unread) {
            if (!move(join(dir, `${message.id}.json`), reserved(message.id))) continue;
            handed.set(message.id, message);
            const next = envelope(message);
            if (text.length + next.length > injectionChars) flush();
            text += `${text ? "\n" : ""}${next}`;
          }
          flush();
        },
        // A reader that died holds nothing; one that lives finishes within moments.
        { waitMs: 1_000 },
      );
    } finally {
      busy = false;
    }
  }
  return { poll, waiting: () => handed.size };
}
export type Mailbox = ReturnType<typeof createMailbox>;
