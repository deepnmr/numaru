// How one running session reaches another: a socket per session that only this user can open, one request per connection.
// It carries no messages. Those are in the store; the socket says "look now" and asks the session about itself. One kind of
// answer is a stream: the connection stays open and carries one event a line until the session ends it or the reader leaves.
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdtempSync, readdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { callSignal } from "../core/call-signal.ts";
import { isRecord, ensurePrivateDir } from "../core/private-files.ts";
import { processAlive } from "../core/process.ts";
import { onRecords } from "../core/records.ts";
import { probeMs } from "./limits.ts";

/** The system allows about a hundred bytes for the path of a socket. */
const mostPathBytes = 100;
const largestRequest = 256 * 1024;
const largestAnswer = 1024 * 1024;
const envelopeKeys = new Set(["secret", "type", "data"]);
const closeStreamsMs = 1000;

export interface Info {
  thread_id: string;
  name: string | null;
  cwd: string;
  file: string | null;
  surface: "terminal" | "hosted" | "program";
  phase: "idle" | "mid_turn" | "waiting_question" | "compacting";
  turn_id: string;
  model: string | null;
  thinking: string;
  /** The user is writing something. Messages wait until it is sent or deleted. */
  user_is_writing: boolean;
  /**
   * Questions of a session without a screen that somebody has to answer. `placeholder`: the hint its empty field would show.
   * `permission`: only the person may approve it.
   */
  waiting: { request_id: string; kind: string; title: string; options?: string[]; placeholder?: string; permission?: true }[];
  /** The session that opened this one. */
  created_by?: string;
  archived?: true;
}
export interface Address {
  socket: string;
  secret: string;
}
export type Handler = (type: string, data: Record<string, unknown>) => Promise<unknown>;
/** What a handler answers to keep the connection open: `first`, then every event of `events`, each on a line of its own. */
export class Stream {
  readonly first: unknown;
  readonly events: AsyncIterable<unknown>;
  readonly stop: () => void;
  constructor(first: unknown, events: AsyncIterable<unknown>, stop: () => void) {
    this.first = first;
    this.events = events;
    this.stop = stop;
  }
}
/** Writes events while the reader takes them; the stream keeps what waits, so nothing piles up here. */
async function pour(connection: Socket, stream: Stream): Promise<void> {
  connection.setTimeout(0);
  connection.once("close", stream.stop);
  connection.write(`${JSON.stringify({ ok: true, data: stream.first, stream: true })}\n`);
  for await (const event of stream.events) {
    if (connection.destroyed) break;
    if (connection.write(`${JSON.stringify({ event })}\n`)) continue;
    await new Promise<void>((done) => {
      const go = () => {
        connection.off("drain", go);
        connection.off("close", go);
        done();
      };
      connection.on("drain", go);
      connection.on("close", go);
    });
  }
  connection.end();
}
/** The other side answered and refused; `reason` is its own word for why. */
export class Refused extends Error {
  reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

const unreached = {
  not_running: "The session is not running.",
  permission_denied: "This process has no permission to reach the session.",
  timeout: "The session did not answer in time.",
  unreachable: "The session cannot be reached.",
} as const;
export type UnreachedReason = keyof typeof unreached;
const reasons: Readonly<Record<string, UnreachedReason>> = {
  ECONNREFUSED: "not_running",
  ENOENT: "not_running",
  EPERM: "permission_denied",
  EACCES: "permission_denied",
  ETIMEDOUT: "timeout",
};
/** Nobody answered. The message is one of a fixed few; what the system said, with the path of the socket, is only the cause. */
export class Unreached extends Error {
  reason: UnreachedReason;
  constructor(reason: UnreachedReason, cause?: Error) {
    super(unreached[reason], { cause });
    this.reason = reason;
  }
  static from(error: NodeJS.ErrnoException): Unreached {
    return new Unreached(reasons[error.code ?? ""] ?? "unreachable", error);
  }
}

/** Removes the sockets of processes that ended without closing them. */
function sweep(folder: string): void {
  for (const name of readdirSync(folder)) {
    const pid = /^(\d+)-[0-9a-f]{12}\.sock$/.exec(name)?.[1];
    if (pid && !processAlive(Number(pid))) rmSync(join(folder, name), { force: true });
  }
}
function socketFolder(dir: string, name: string, temporary: readonly string[]): { folder: string; own: boolean } {
  const fits = (folder: string) => Buffer.byteLength(join(folder, name)) <= mostPathBytes;
  const usual = join(dir, "s");
  if (fits(usual)) return { folder: ensurePrivateDir(usual), own: false };
  const user = `numaru-${process.getuid?.() ?? 0}`;
  for (const base of temporary) {
    if (!fits(join(base, user))) continue;
    try {
      const folder = ensurePrivateDir(join(base, user));
      if (statSync(folder).uid === process.getuid?.()) return { folder, own: false };
    } catch {
      // Everybody can write there: the name is a link, a file or the folder of another user.
    }
  }
  return { folder: mkdtempSync(join(temporary.at(-1)!, `${user}-`)), own: true };
}
/** Compares in a time that does not depend on how much is right. */
function same(given: unknown, secret: string): boolean {
  const [one, other] = [Buffer.from(typeof given === "string" ? given : ""), Buffer.from(secret)];
  return one.length === other.length && timingSafeEqual(one, other);
}

export async function listen(dir: string, handle: Handler, temporary: readonly string[] = [tmpdir(), "/tmp"], idleMs = 30_000): Promise<Address & { close(): void }> {
  const name = `${process.pid}-${randomBytes(6).toString("hex")}.sock`;
  const { folder, own } = socketFolder(dir, name, temporary);
  if (!own) sweep(folder);
  const socket = join(folder, name);
  const secret = randomUUID();
  const open = new Set<Socket>();
  const streaming = new Set<Socket>();
  const server = createServer((connection) => {
    open.add(connection);
    connection.on("close", () => {
      open.delete(connection);
      streaming.delete(connection);
    });
    connection.on("error", () => connection.destroy());
    connection.setTimeout(idleMs, () => connection.destroy());
    let size = 0;
    connection.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > largestRequest) connection.destroy();
    });
    let asked = false;
    onRecords(connection, (request) => {
      if (asked) return;
      asked = true;
      const reply = (value: Record<string, unknown>) => connection.end(`${JSON.stringify(value)}\n`);
      if (!same(request.secret, secret) || typeof request.type !== "string") return void connection.destroy();
      const extra = Object.keys(request).find((key) => !envelopeKeys.has(key));
      if (extra !== undefined || (request.data !== undefined && !isRecord(request.data)))
        return reply({ ok: false, refused: false, error: `invalid_request: ${extra === undefined ? "data must be an object" : `unknown field ${JSON.stringify(extra)}`}` });
      handle(request.type, isRecord(request.data) ? request.data : {}).then(
        (data) => {
          if (!(data instanceof Stream)) return reply({ ok: true, data });
          if (connection.destroyed) return data.stop();
          streaming.add(connection);
          pour(connection, data).catch(() => connection.destroy());
        },
        (error: unknown) => reply({ ok: false, refused: error instanceof Refused, error: error instanceof Refused ? error.reason : String(error instanceof Error ? error.message : error) }),
      );
    });
  });
  await new Promise<void>((done, failed) => {
    server.once("error", failed);
    server.listen(socket, done);
  });
  // A waiting socket must not keep a finished program alive.
  server.unref();
  return {
    socket,
    secret,
    close() {
      server.close();
      // A stream that was ended tells its last events, the close among them, unless its reader is too slow for that.
      for (const connection of open) if (!streaming.has(connection)) connection.destroy();
      if (streaming.size > 0) setTimeout(() => streaming.forEach((connection) => connection.destroy()), closeStreamsMs).unref();
      rmSync(socket, { force: true });
      if (own) rmdirSync(folder);
    },
  };
}

export interface Opened<T> {
  first: T;
  close(): void;
  /** Settles when the connection is gone, for whatever reason. */
  ended: Promise<void>;
}
/**
 * Opens a stream of a session: resolves with its first answer, then hands every event to `onEvent` until the connection
 * ends. Throws as `request` does when the session refuses or does not answer in time.
 */
export function openStream<T>({ socket, secret }: Address, type: string, data: Record<string, unknown>, onEvent: (event: unknown) => void, timeoutMs = probeMs, signal?: AbortSignal): Promise<Opened<T>> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((done, failed) => {
    const connection = createConnection(socket);
    const cancel = () => end(new Error("The stream was cancelled."));
    let opened = false;
    let gone: () => void = () => {};
    const ended = new Promise<void>((settle) => (gone = settle));
    const end = (error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      connection.destroy();
      if (!opened) failed(error ?? new Error("The session closed the connection."));
      gone();
    };
    const timer = setTimeout(() => end(new Unreached("timeout")), timeoutMs);
    connection.on("error", (error) => end(Unreached.from(error)));
    signal?.addEventListener("abort", cancel, { once: true });
    connection.on("close", () => end());
    connection.on("connect", () => connection.write(`${JSON.stringify({ secret, type, data })}\n`));
    // One line is bounded, however long the stream goes on.
    let line = 0;
    connection.on("data", (chunk: Buffer) => {
      const last = chunk.lastIndexOf(10);
      line = last < 0 ? line + chunk.length : chunk.length - last - 1;
      if (line > largestAnswer) end(new Error("An event of the session is too long."));
    });
    onRecords(connection, (record) => {
      if (signal?.aborted) return;
      if (opened) return void ("event" in record && onEvent(record.event));
      if (record.ok !== true) return end(record.refused === true ? new Refused(String(record.error)) : new Error(String(record.error)));
      if (record.stream !== true) return end(new Error("The session answered without a stream."));
      opened = true;
      clearTimeout(timer);
      done({ first: record.data as T, close: () => connection.destroy(), ended });
    });
  });
}

/** Asks a session. Throws `Refused` when it says no, and `Unreached` when nobody answers in time. */
export function request<T>({ socket, secret }: Address, type: string, data: Record<string, unknown> = {}, timeoutMs = probeMs): Promise<T> {
  const signal = callSignal();
  if (signal?.aborted) return Promise.reject(new Error("The call was cancelled before the session was asked."));
  return new Promise((done, failed) => {
    const connection = createConnection(socket);
    const cancelled = () => end(new Error("The call was cancelled before the session answered."));
    const end = (error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancelled);
      connection.destroy();
      if (error) failed(error);
    };
    const timer = setTimeout(() => end(new Unreached("timeout")), timeoutMs);
    signal?.addEventListener("abort", cancelled, { once: true });
    connection.on("error", (error) => end(Unreached.from(error)));
    connection.on("close", () => end(new Error("The session closed the connection.")));
    connection.on("connect", () => connection.write(`${JSON.stringify({ secret, type, data })}\n`));
    let size = 0;
    connection.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > largestAnswer) end(new Error("The answer of the session is too long."));
    });
    onRecords(connection, (reply) => {
      if (reply.ok === true) {
        done(reply.data as T);
        end();
      } else end(reply.refused === true ? new Refused(String(reply.error)) : new Error(String(reply.error)));
    });
  });
}
