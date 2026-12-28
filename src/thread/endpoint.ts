// How one running session reaches another: a socket per session that only this user can open, one request per connection.
// It carries no messages. Those are in the store; the socket says "look now" and asks the session about itself.
import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord, ensurePrivateDir } from "../core/private-files.ts";
import { onRecords } from "../core/records.ts";
import { probeMs } from "./limits.ts";

/** The system allows about a hundred bytes for the path of a socket. */
const mostPathBytes = 100;
const largestRequest = 256 * 1024;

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
  /** Questions of a session without a screen that somebody has to answer. */
  waiting: { request_id: string; kind: string; title: string; options?: string[] }[];
}
export interface Address {
  socket: string;
  secret: string;
}
export type Handler = (type: string, data: Record<string, unknown>) => Promise<unknown>;
/** The other side answered and refused; `reason` is its own word for why. */
export class Refused extends Error {
  reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

function socketPath(dir: string): string {
  const name = `${createHash("sha256").update(randomUUID()).digest("hex").slice(0, 16)}.sock`;
  const usual = join(dir, "s", name);
  if (Buffer.byteLength(usual) <= mostPathBytes) {
    ensurePrivateDir(join(dir, "s"));
    return usual;
  }
  const short = (base: string) => join(base, `numaru-${process.getuid?.() ?? 0}`);
  const other = [tmpdir(), "/tmp"].map(short).find((base) => Buffer.byteLength(join(base, name)) <= mostPathBytes) ?? short("/tmp");
  // Refuses a link and tightens the folder; one of another user cannot be tightened and throws.
  return join(ensurePrivateDir(other), name);
}

export async function listen(dir: string, handle: Handler): Promise<Address & { close(): void }> {
  const socket = socketPath(dir);
  const secret = randomUUID();
  const open = new Set<Socket>();
  const server = createServer((connection) => {
    open.add(connection);
    connection.on("close", () => open.delete(connection));
    connection.on("error", () => connection.destroy());
    connection.setTimeout(30_000, () => connection.destroy());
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
      if (request.secret !== secret || typeof request.type !== "string") return void connection.destroy();
      handle(request.type, isRecord(request.data) ? request.data : {}).then(
        (data) => reply({ ok: true, data }),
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
      for (const connection of open) connection.destroy();
      rmSync(socket, { force: true });
    },
  };
}

/** Asks a session. Throws `Refused` when it says no, and an ordinary error when nobody answers in time. */
export function request<T>({ socket, secret }: Address, type: string, data: Record<string, unknown> = {}, timeoutMs = probeMs): Promise<T> {
  return new Promise((done, failed) => {
    const connection = createConnection(socket);
    const end = (error?: Error) => {
      clearTimeout(timer);
      connection.destroy();
      if (error) failed(error);
    };
    const timer = setTimeout(() => end(new Error("The session does not answer.")), timeoutMs);
    connection.on("error", (error) => end(error));
    connection.on("close", () => end(new Error("The session closed the connection.")));
    connection.on("connect", () => connection.write(`${JSON.stringify({ secret, type, data })}\n`));
    onRecords(connection, (reply) => {
      if (reply.ok === true) {
        done(reply.data as T);
        end();
      } else end(reply.refused === true ? new Refused(String(reply.error)) : new Error(String(reply.error)));
    });
  });
}
