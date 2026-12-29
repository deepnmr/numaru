// What a problem report holds besides the description: the end of this conversation, recent engine logs and the
// settings. All of it stays on this computer.
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BranchMessage } from "../contract.ts";
import { maskAssignments, maskEnvironment, redactSecrets } from "../core/secrets.ts";

export const messageLimit = 50;
/** Characters a long message keeps at its start and at its end. */
const keep = 1200;
const logWindowMs = 15 * 60 * 1000;
const linesPerLog = 200;
const logTailBytes = 512 * 1024;
const longestLogValue = 160;
/** Fields of a log line that say what happened, never what was written. Any other field stays out. */
const logFields = [
  "ts", "timestamp", "level", "event", "component", "source", "kind", "type", "reason", "code", "status", "outcome",
  "durationMs", "elapsedMs", "latencyMs", "ms", "attempt", "attempts", "turn", "from", "to", "chainKey", "model",
  "provider", "sessionId", "threadId", "taskId", "requestId", "pid", "exitCode", "signal",
] as const;

/** Masks what looks like a secret: known key shapes, `name = value` pairs and credentials in variables. */
export function mask(text: string, extra: readonly string[] = []): { text: string; masked: number } {
  const masked = maskEnvironment(maskAssignments(redactSecrets(text, extra).text));
  const marks = (value: string) => value.split("[masked:").length - 1;
  return { text: masked, masked: marks(masked) - marks(text) };
}

const shorten = (text: string) => (text.length <= keep * 2 ? text : `${text.slice(0, keep)} [${text.length - keep * 2} characters cut] ${text.slice(-keep)}`);

/** The last messages of the conversation as plain lines. What layers keep for themselves (memory, notes) stays out. */
export function transcriptText(messages: readonly BranchMessage[]): string {
  return messages
    .filter((message) => message.role !== "custom")
    .slice(-messageLimit)
    .map(({ role, text }) => {
      const body = shorten(text.trim()).split(/\r?\n/).filter((line) => line.trim() !== "").join("\n  ");
      return `${role}: ${body || "(no text)"}`;
    })
    .join("\n");
}

/** Values under names that speak of a secret, and everything in `headers` and `env`, whatever they look like. */
export function blankSecrets(value: unknown, inside = false): unknown {
  if (Array.isArray(value)) return value.map((item) => blankSecrets(item, inside));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => {
        const words = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/-/g, "_").toLowerCase();
        const secret =
          /(^|_)(api_?key|keys?|tokens?|access_token|refresh_token|id_token|secrets?|password|passwd|passphrase|authorization|auth|cookies?|credentials?|private_key|client_secret|bearer|session_key)$/.test(words) &&
          !/(^|_)(max|min|limit|count|budget|window|length|size|context)(_|$)/.test(words);
        if (inside || secret) return [key, child !== null && typeof child === "object" ? blankSecrets(child, true) : "<blanked>"];
        return [key, blankSecrets(child, ["headers", "env"].includes(key.toLowerCase()))];
      }),
    );
  }
  if (inside) return "<blanked>";
  return typeof value === "string" ? value.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/\s]+@/i, "$1<blanked>@") : value;
}

function tail(path: string): string {
  const { size } = statSync(path);
  const start = Math.max(0, size - logTailBytes);
  const buffer = Buffer.alloc(size - start);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    closeSync(fd);
  }
  const text = buffer.toString("utf8");
  // A cut line at the start is no line.
  return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
}

function logLine(line: string, since: number): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const at = Date.parse(String(record.ts ?? record.timestamp ?? ""));
  if (Number.isNaN(at) || at < since) return undefined;
  const kept: Record<string, string | number | boolean> = {};
  for (const field of logFields) {
    const value = record[field];
    if (typeof value === "number" || typeof value === "boolean") kept[field] = value;
    else if (typeof value === "string" && value.length <= longestLogValue && !/[\r\n]/.test(value)) kept[field] = value;
  }
  return JSON.stringify(kept);
}

/** The last quarter of an hour of `<agent folder>/logs/*.log`, each line cut down to `logFields`. Lines of every session are there. */
export function logText(agentDir: string, now: Date): string {
  const dir = join(agentDir, "logs");
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".log")).sort();
  } catch {
    return "";
  }
  const since = now.getTime() - logWindowMs;
  return names
    .flatMap((name) => {
      let text: string;
      try {
        text = tail(join(dir, name));
      } catch {
        return [];
      }
      const lines = text.split("\n").flatMap((line) => logLine(line, since) ?? []).slice(-linesPerLog);
      return lines.length > 0 ? [`### ${name}\n${lines.join("\n")}`] : [];
    })
    .join("\n\n");
}
