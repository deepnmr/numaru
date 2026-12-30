import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { pathToFileURL } from "node:url";
import { childEnvironment } from "../core/child-environment.ts";
import { isRecord } from "../core/private-files.ts";
import { signalGroup } from "../core/process.ts";

/** A request with a time limit of its own ran out. The server goes on. */
export class RequestTimeout extends Error {}

/** The value at a dotted path, null where numaru has none. An empty object there makes strict servers exit. */
function setting(settings: unknown, section: unknown): unknown {
  if (typeof section !== "string" || section === "") return settings;
  let value = settings;
  for (const key of section.split(".")) {
    if (!isRecord(value) || !Object.hasOwn(value, key)) return null;
    value = value[key];
  }
  return value ?? null;
}

export class Client {
  /** Sent once with didChangeConfiguration and read back by workspace/configuration. */
  readonly settings = { json: { validate: { enable: true } } };
  private readonly root: string;
  process: ChildProcessWithoutNullStreams;
  dead = false;
  private killed = false;
  private buffer = Buffer.alloc(0);
  private sequence = 0;
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  readonly closed: Promise<void>;
  onNotification: (method: string, params: unknown) => void = () => {};
  constructor(
    command: string,
    args: string[],
    root: string,
    privateTimeout: number,
  ) {
    this.timeout = privateTimeout;
    this.root = root;
    this.process = spawn(command, args, {
      cwd: root,
      stdio: "pipe",
      detached: true,
      env: childEnvironment(),
    });
    this.closed = new Promise((resolve) =>
      this.process.once("close", () => {
        this.killed = true;
        this.fail(new Error("Language server exited"));
        resolve();
      }),
    );
    this.process.on("error", (error) => this.fail(error));
    this.process.stdin.on("error", (error) => this.fail(error));
    this.process.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
    this.process.stderr.resume();
  }
  private timeout: number;
  private fail(error: Error): void {
    this.dead = true;
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    this.pending.clear();
  }
  private send(value: object): void {
    const body = Buffer.from(JSON.stringify(value));
    this.process.stdin.write(
      Buffer.concat([
        Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
        body,
      ]),
    );
  }
  notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }
  /** Without a limit of its own, a request that is not answered in time ends the server. */
  request(method: string, params?: unknown, limitMs?: number): Promise<unknown> {
    if (this.dead) return Promise.reject(new Error("Language server exited"));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (limitMs !== undefined) {
          this.pending.delete(id);
          this.notify("$/cancelRequest", { id });
          reject(new RequestTimeout(`Language server request timed out: ${method}`));
          return;
        }
        this.fail(new Error(`Language server request timed out: ${method}`));
        this.kill();
      }, limitMs ?? this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  private receive(chunk: Buffer): void {
    if (this.buffer.length + chunk.length > 8 * 1024 * 1024) {
      this.fail(new Error("Language server frame exceeds limit"));
      this.kill();
      return;
    }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) {
        if (this.buffer.length > 8192) {
          this.fail(new Error("Language server header exceeds limit"));
          this.kill();
        }
        return;
      }
      const match = /Content-Length:\s*(\d+)/i.exec(
        this.buffer.subarray(0, end).toString(),
      );
      if (!match) {
        this.fail(new Error("Invalid language server frame"));
        this.kill();
        return;
      }
      const length = Number(match[1]);
      if (
        end > 8192 ||
        !Number.isSafeInteger(length) ||
        length > 8 * 1024 * 1024 - 8196
      ) {
        this.fail(new Error("Language server frame exceeds limit"));
        this.kill();
        return;
      }
      if (this.buffer.length < end + 4 + length) return;
      const body = this.buffer.subarray(end + 4, end + 4 + length);
      this.buffer = this.buffer.subarray(end + 4 + length);
      let message: {
        id?: number;
        method?: string;
        params?: unknown;
        result?: unknown;
        error?: { message: string; code?: number };
      };
      try {
        message = JSON.parse(body.toString()) as typeof message;
        if (!message || typeof message !== "object" || Array.isArray(message))
          throw new Error("Invalid message");
      } catch {
        this.fail(new Error("Invalid language server JSON"));
        this.kill();
        return;
      }
      if (message.method) {
        if (message.id !== undefined) {
          const items =
            (message.params as { items?: unknown[] } | undefined)?.items ?? [];
          if (!Array.isArray(items)) {
            this.fail(
              new Error("Invalid language server configuration request"),
            );
            this.kill();
            return;
          }
          const answers: Record<string, unknown> = {
            "workspace/configuration": items.map((item) => setting(this.settings, isRecord(item) ? item.section : undefined)),
            "workspace/workspaceFolders": [{ uri: pathToFileURL(this.root).href, name: "workspace" }],
            "client/registerCapability": null,
            "client/unregisterCapability": null,
            "window/workDoneProgress/create": null,
            "window/showMessageRequest": null,
          };
          this.send({
            jsonrpc: "2.0",
            id: message.id,
            ...(Object.hasOwn(answers, message.method)
              ? { result: answers[message.method] }
              : { error: { code: -32601, message: "Method not supported" } }),
          });
        } else this.onNotification(message.method, message.params);
      } else if (message.id !== undefined) {
        const item = this.pending.get(message.id);
        if (!item) continue;
        clearTimeout(item.timer);
        this.pending.delete(message.id);
        if (message.error) item.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
        else item.resolve(message.result);
      }
    }
  }
  kill(): void {
    if (this.killed) return;
    this.killed = true;
    if (this.process.pid !== undefined) {
      try {
        signalGroup(this.process.pid, "SIGKILL");
      } catch {
        /* Already exited. */
      }
    }
  }
  async stop(): Promise<void> {
    if (!this.dead) {
      try {
        await this.request("shutdown");
        this.notify("exit");
      } catch {
        /* Timeout already terminates the group. */
      }
    }
    this.kill();
    await this.closed;
  }
}
