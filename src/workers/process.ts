// One worker: a second nmr in RPC mode with a saved session, so that its conversation survives the process.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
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
  const { command, args, env } = launchInvocation("off", process.argv, inheritedFlags(process.argv, options.cwd));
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
  return drive(child, options);
};

/**
 * What the worker reads as text. The engine runs a message that begins with a slash as a command or template of the
 * worker's own session; only /skill: is meant that way. Its RPC prompt has no switch for it, and the leading space
 * keeps its command lookup from matching.
 */
export const asText = (message: string): string => (message.startsWith("/") && !message.startsWith("/skill:") ? ` ${message}` : message);

/** Speaks the RPC protocol of the engine with a started worker process. */
export function drive(child: ChildProcessWithoutNullStreams, options: WorkerProcessOptions): WorkerProcess {
  // A worker must not keep a finished session alive. It ends by itself when its input closes.
  child.unref();
  for (const stream of [child.stdin, child.stdout, child.stderr]) (stream as unknown as { unref?(): void }).unref?.();

  let ended = false;
  let running = false;
  let unanswered = 0;
  let said = 0;
  const pending = new Map<string, { message: string; again: boolean }>();
  /** Refused while a turn was at work, as during a compaction: they go again when it has ended. */
  const refused: string[] = [];
  let turned = false;
  let stderr = "";
  let answer: { text: string; error: string | undefined; model: ModelRef | undefined } = { text: "", error: undefined, model: undefined };
  const send = (record: Record<string, unknown>) => {
    if (!ended && child.stdin.writable) child.stdin.write(`${JSON.stringify(record)}\n`);
  };
  const say = (message: string, again = false) => {
    const id = `say-${++said}`;
    pending.set(id, { message, again });
    unanswered++;
    send({ id, type: "prompt", message: asText(message), streamingBehavior: "steer" });
  };
  const settle = () => {
    if (refused.length > 0) {
      for (const message of refused.splice(0)) say(message, true);
      return;
    }
    turned = false;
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
          const asked = pending.get(String(record.id));
          pending.delete(String(record.id));
          if (record.success === false) {
            // A turn is not failed by a message it could not take in.
            if ((running || turned) && asked && !asked.again) refused.push(asked.message);
            else answer.error = String(record.error ?? "The message was refused.");
          } else if (isRecord(record.data) && record.data.disposition === "started") running = true;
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
        turned = true;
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
    say: (message) => say(message),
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
}
