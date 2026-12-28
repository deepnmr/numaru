// One worker: a second nmr in RPC mode with a saved session, so that its conversation survives the process.
import { spawn } from "node:child_process";
import type { ModelRef } from "../contract.ts";
import type { ChainModel } from "../services.ts";
import { inheritedFlags, launchInvocation, workerRole } from "../core/launch.ts";
import { isRecord } from "../core/private-files.ts";
import { onRecords } from "../core/records.ts";

export type WorkerEvent =
  | { kind: "opened"; sessionFile: string | undefined; sessionId: string | undefined }
  | { kind: "started" }
  | { kind: "activity"; tool: string | undefined; line: string | undefined }
  | { kind: "settled"; text: string; error: string | undefined; model: ModelRef | undefined }
  | { kind: "ended"; reason: string };

export interface Dialog {
  method: "confirm" | "select" | "input" | "editor";
  title: string;
  message: string;
  options: string[];
}
export interface WorkerProcessOptions {
  cwd: string;
  sessionDir: string;
  /** Continue this saved session instead of starting a new one. */
  sessionFile: string | undefined;
  model: ChainModel | undefined;
  /** Names of the tools the worker may have. */
  tools: readonly string[];
  /** File with the text added to the system prompt. */
  instructions: string | undefined;
  env: Readonly<Record<string, string>>;
  /** Answers a question of the worker: the permission rules may ask. Undefined refuses. */
  dialog(dialog: Dialog): Promise<string | boolean | undefined>;
  on(event: WorkerEvent): void;
}
export interface WorkerProcess {
  /** Starts a turn, or steers the one that runs. */
  say(message: string): void;
  close(): void;
}
export type StartWorker = (options: WorkerProcessOptions) => WorkerProcess;

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((part: unknown) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "")).join("")
    : "";
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

export const startWorker: StartWorker = (options) => {
  const { command, args, env } = launchInvocation("off", process.argv, inheritedFlags());
  const child = spawn(
    command,
    [
      ...args,
      ...["--mode", "rpc", "--session-dir", options.sessionDir],
      ...(options.sessionFile ? ["--session", options.sessionFile] : []),
      ...(options.model ? ["--model", `${options.model.provider}/${options.model.id}`] : []),
      ...(options.model?.level ? ["--thinking", options.model.level] : []),
      ...["--tools", options.tools.join(",")],
      ...(options.instructions ? ["--append-system-prompt", options.instructions] : []),
    ],
    { cwd: options.cwd, env: { ...env, ...options.env, [workerRole]: "1" }, stdio: ["pipe", "pipe", "pipe"], shell: false },
  );
  // A worker must not keep a finished session alive. It ends by itself when its input closes.
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr]) (stream as unknown as { unref?(): void }).unref?.();

  let ended = false;
  let running = false;
  let unanswered = 0;
  let stderr = "";
  let answer: { text: string; error: string | undefined; model: ModelRef | undefined } = { text: "", error: undefined, model: undefined };
  const send = (record: Record<string, unknown>) => {
    if (!ended && child.stdin.writable) child.stdin.write(`${JSON.stringify(record)}\n`);
  };
  const settle = () => {
    options.on({ kind: "settled", ...answer });
    answer = { text: "", error: undefined, model: undefined };
  };
  const end = (reason: string) => {
    if (ended) return;
    ended = true;
    options.on({ kind: "ended", reason });
  };
  async function ask(id: string, record: Record<string, unknown>): Promise<void> {
    let value: string | boolean | undefined;
    try {
      value = await options.dialog({
        method: record.method as Dialog["method"],
        title: String(record.title ?? ""),
        message: String(record.message ?? ""),
        options: strings(record.options),
      });
    } catch {
      value = undefined;
    }
    if (value === undefined) send({ type: "extension_ui_response", id, cancelled: true });
    else send({ type: "extension_ui_response", id, ...(typeof value === "boolean" ? { confirmed: value } : { value }) });
  }
  onRecords(child.stdout, (record) => {
    switch (record.type) {
      case "extension_ui_request":
        if (typeof record.id === "string" && ["confirm", "select", "input", "editor"].includes(String(record.method))) void ask(record.id, record);
        break;
      case "response":
        if (record.command === "get_state" && isRecord(record.data)) {
          const { sessionFile, sessionId } = record.data;
          options.on({
            kind: "opened",
            sessionFile: typeof sessionFile === "string" ? sessionFile : undefined,
            sessionId: typeof sessionId === "string" ? sessionId : undefined,
          });
        } else if (record.command === "prompt") {
          unanswered--;
          if (record.success === false) answer.error = String(record.error ?? "The message was refused.");
          else if (isRecord(record.data) && record.data.disposition === "started") running = true;
          if (!running && unanswered === 0) settle();
        }
        break;
      case "agent_start":
        running = true;
        options.on({ kind: "started" });
        break;
      case "tool_execution_start":
        options.on({ kind: "activity", tool: String(record.toolName), line: undefined });
        break;
      case "message_end": {
        const { message } = record;
        if (!isRecord(message) || message.role !== "assistant") break;
        const text = textOf(message.content);
        answer = {
          text: text || answer.text,
          error:
            message.stopReason === "error"
              ? String(message.errorMessage ?? "The model failed.")
              : message.stopReason === "aborted"
                ? "The turn was interrupted."
                : undefined,
          model:
            typeof message.provider === "string" && typeof message.model === "string" ? { provider: message.provider, id: message.model } : answer.model,
        };
        options.on({ kind: "activity", tool: undefined, line: text.trim().split("\n")[0] || undefined });
        break;
      }
      case "agent_settled":
        running = false;
        // A message sent while the turn was ending starts one of its own; that one counts too.
        if (unanswered === 0) settle();
        break;
    }
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-2000);
  });
  child.stdin.on("error", () => {});
  child.on("error", (error) => end(error.message));
  child.on("close", (code) => end(`The worker process ended (${code}). ${stderr.trim()}`.trim()));
  send({ type: "get_state" });

  return {
    say(message) {
      unanswered++;
      send({ type: "prompt", message, streamingBehavior: "steer" });
    },
    close() {
      if (ended) return;
      ended = true;
      child.stdin.end();
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 2000).unref();
    },
  };
};
