// One resident process: a second nmr in RPC mode that keeps its conversation for as long as the session lives.
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { ModelRef } from "../contract.ts";
import { launchInvocation } from "../core/launch.ts";
import { isRecord } from "../core/private-files.ts";
import { workerTools } from "./worker.ts";

export interface ToolAnswer {
  text: string;
  failed?: boolean;
}
export interface ResidentOptions {
  cwd: string;
  model: ModelRef | undefined;
  instructions: string;
  answer(tool: string, args: Record<string, unknown>): ToolAnswer | Promise<ToolAnswer>;
}
export interface TurnResult {
  /** Undefined when the turn ended normally or was stopped on purpose. */
  error: string | undefined;
  /** Size of the conversation as the provider counted it. */
  tokens: number;
}
export interface Resident {
  /** Sends one message and settles when the resident has finished with it. */
  turn(message: string): Promise<TurnResult>;
  /** Adds a message to the running turn. */
  steer(message: string): void;
  abort(): void;
  close(): void;
}
export type StartResident = (options: ResidentOptions) => Resident;

export const startResident: StartResident = (options) => {
  const { command, args, env } = launchInvocation("worker");
  const child = spawn(
    command,
    [
      ...args,
      ...["--mode", "rpc", "--no-skills", "--no-prompt-templates", "--no-mcp", "--no-approve", "--offline"],
      ...["--tools", workerTools.map((tool) => tool.name).join(",")],
      ...["--thinking", "low", "--system-prompt", options.instructions],
      ...(options.model ? ["--model", `${options.model.provider}/${options.model.id}`] : []),
    ],
    { cwd: options.cwd, env, stdio: ["pipe", "pipe", "pipe"], shell: false },
  );
  // The resident must never keep a finished session alive. It ends by itself when its input closes.
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr])
    (stream as unknown as { unref?(): void }).unref?.();

  let current: { done(result: TurnResult): void; error: string | undefined; tokens: number } | undefined;
  let ended: string | undefined;
  let running = false;
  let unanswered = 0;
  let stderr = "";
  const send = (record: Record<string, unknown>) => {
    if (ended === undefined && child.stdin.writable) child.stdin.write(`${JSON.stringify(record)}\n`);
  };
  const finish = (error?: string) => {
    const turn = current;
    current = undefined;
    turn?.done({ error: error ?? turn.error, tokens: turn.tokens });
  };
  const end = (reason: string) => {
    ended ??= reason;
    finish(ended);
  };
  async function reply(id: string, title: unknown): Promise<void> {
    let answer: ToolAnswer;
    try {
      const request: unknown = JSON.parse(String(title));
      if (!isRecord(request) || !isRecord(request.args)) throw new Error("Unreadable request.");
      answer = await options.answer(String(request.tool), request.args);
    } catch (error) {
      answer = { text: error instanceof Error ? error.message : String(error), failed: true };
    }
    send({ type: "extension_ui_response", id, value: JSON.stringify(answer) });
  }
  const receive = (record: Record<string, unknown>) => {
    if (record.type === "extension_ui_request" && typeof record.id === "string") {
      if (!["input", "confirm", "select", "editor"].includes(String(record.method))) return;
      // Anything else a helper process asks for is refused.
      if (record.method === "input") void reply(record.id, record.title);
      else send({ type: "extension_ui_response", id: record.id, cancelled: true });
    } else if (record.type === "response" && record.command === "prompt") {
      unanswered--;
      if (record.success === false) finish(String(record.error ?? "The prompt was refused."));
      else if (isRecord(record.data) && record.data.disposition === "started") running = true;
      else if (!running && unanswered === 0) finish();
    } else if (record.type === "message_end" && current && isRecord(record.message) && record.message.role === "assistant") {
      const { usage, stopReason, errorMessage } = record.message;
      current.error = stopReason === "error" ? String(errorMessage ?? "The model failed.") : undefined;
      if (isRecord(usage))
        current.tokens = ["input", "output", "cacheRead", "cacheWrite"].reduce(
          (sum, key) => sum + (typeof usage[key] === "number" ? usage[key] : 0),
          0,
        );
    } else if (record.type === "agent_settled") {
      running = false;
      // A message sent while the turn was ending starts a run of its own; wait for that one too.
      if (unanswered === 0) finish();
    }
  };

  const decoder = new StringDecoder("utf8");
  let buffer = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += decoder.write(chunk);
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const raw = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      let record: unknown;
      try {
        record = JSON.parse(raw);
      } catch {
        continue;
      }
      if (isRecord(record)) receive(record);
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-2000);
  });
  child.stdin.on("error", () => {});
  child.on("error", (error) => end(error.message));
  child.on("close", (code) => end(`The resident process ended (${code}). ${stderr.trim()}`.trim()));

  return {
    turn(message) {
      if (ended !== undefined) return Promise.resolve({ error: ended, tokens: 0 });
      return new Promise((done) => {
        current = { done, error: undefined, tokens: 0 };
        unanswered++;
        send({ type: "prompt", message });
      });
    },
    steer(message) {
      if (ended !== undefined || current === undefined) return;
      unanswered++;
      send({ type: "prompt", message, streamingBehavior: "steer" });
    },
    abort: () => send({ type: "abort" }),
    close() {
      if (ended !== undefined) return;
      child.stdin.end();
      child.kill("SIGTERM");
      end("closed");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 2000).unref();
    },
  };
};
