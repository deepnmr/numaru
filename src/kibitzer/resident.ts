// One resident process: a second nmr in RPC mode that keeps its conversation for as long as the session lives.
import { spawn } from "node:child_process";
import type { ModelRef } from "../contract.ts";
import { launchInvocation } from "../core/launch.ts";
import { isRecord } from "../core/private-files.ts";
import { onRecords } from "../core/records.ts";
import { toolNames } from "./worker.ts";

export interface ToolAnswer {
  text: string;
  failed?: boolean;
}
export interface ResidentOptions {
  cwd: string;
  model: ModelRef | undefined;
  instructions: string;
  /** Whether it gets the tools that open files of the project. */
  files: boolean;
  answer(tool: string, args: Record<string, unknown>): ToolAnswer | Promise<ToolAnswer>;
}
export interface TurnResult {
  /** Undefined when the turn ended normally or was stopped on purpose. */
  error: string | undefined;
  /** Size of the conversation as the provider counted it. */
  tokens: number;
  /** The process did not run the model it was given: the next candidate of the category may. */
  unavailable?: boolean;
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
      // An extension of the person could take the name of one of the five tools; only the host of the layers loads.
      ...["--no-extensions", "--extension", "builtin:layers"],
      ...["--mode", "rpc", "--no-skills", "--no-prompt-templates", "--no-mcp", "--no-approve", "--offline"],
      ...["--tools", toolNames(options.files).join(",")],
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
  // Before the first message: did the engine open the model it was given? It may take another one, or none.
  const pin = Promise.withResolvers<string | undefined>();
  const wanted = options.model && `${options.model.provider}/${options.model.id}`;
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
    pin.resolve(`The resident ended before it said which model it runs. ${reason}`);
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
    if (record.type === "response" && record.command === "get_state") {
      const model = isRecord(record.data) && isRecord(record.data.model) ? `${String(record.data.model.provider)}/${String(record.data.model.id)}` : undefined;
      pin.resolve(record.success === false || (wanted !== undefined && model !== wanted) ? `The resident opened ${model ?? "no model"} instead of ${wanted ?? "a model"}.` : undefined);
    } else if (record.type === "extension_ui_request" && typeof record.id === "string") {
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

  onRecords(child.stdout, receive);
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-2000);
  });
  child.stdin.on("error", () => {});
  child.on("error", (error) => end(error.message));
  child.on("close", (code) => end(`The resident process ended (${code}). ${stderr.trim()}`.trim()));

  send({ type: "get_state" });
  let pinned = false;
  return {
    async turn(message) {
      if (!pinned) {
        const refused = await pin.promise;
        if (refused !== undefined) return { error: refused, tokens: 0, unavailable: true };
        pinned = true;
      }
      if (ended !== undefined) return { error: ended, tokens: 0 };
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
