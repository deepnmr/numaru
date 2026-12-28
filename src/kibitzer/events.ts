// What the resident gets to see of the session: short, masked events in order.

export type EventKind = "prompt" | "assistant" | "tool_call" | "tool_result";
export interface EventCaps {
  toolArgs: number;
  resultHead: number;
  assistant: number;
  prompt: number;
}

const kept = 20;
const digestChars = 1024;

export function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

export function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&quot;",
  );
}

/** Holds the newest events in full and folds older ones into one line, until the next wake takes them. */
export function createEvents(caps: () => EventCaps, mask: (text: string) => string) {
  let pending: { line: string; short: string }[] = [];
  let folded = 0;
  let digest = "";
  return {
    add(kind: EventKind, position: number, text: string, tool?: string, failed = false) {
      const { toolArgs, resultHead, assistant, prompt } = caps();
      const limit = { prompt, assistant, tool_call: toolArgs, tool_result: resultHead }[kind];
      // Masked before it is cut: a cut must never leave half a secret that no longer looks like one.
      const body = clip(mask(text), limit);
      const label = tool === undefined ? "" : ` tool="${escape(tool)}"`;
      pending.push({
        line: `<event at="${position}" kind="${kind}"${label}${failed ? ' failed="true"' : ""}>${escape(body)}</event>`,
        short: `${kind}${tool === undefined ? "" : ` ${tool}`}: ${clip(body.replace(/\s+/g, " "), 60)}`,
      });
      while (pending.length > kept) {
        folded++;
        digest = `${digest}${digest ? " | " : ""}${pending.shift()!.short}`.slice(-digestChars);
      }
    },
    /** Everything since the last call. */
    take(): string {
      const lines = [
        ...(folded ? [`<earlier events="${folded}">${escape(digest)}</earlier>`] : []),
        ...pending.map((event) => event.line),
      ];
      pending = [];
      folded = 0;
      digest = "";
      return lines.join("\n");
    },
  };
}
