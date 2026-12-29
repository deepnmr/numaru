import type { Api } from "../contract.ts";
import { isRecord } from "./private-files.ts";

/** How providers name the end of an answer they withheld; OpenAI's comes as "incomplete.content_filter". */
const withheld = /(?:^|\.)(?:refusal|sensitive|content_filter|safety|prohibited_content|blocklist|spii)$/i;
/** The wordings the engine and Anthropic leave when nothing else says so. */
const worded =
  /^The model refused to complete the request|^Provider stopped with: (?:sensitive|safety|prohibited_content|blocklist|spii)\b|\bcontent_filter\b|\bblocked under Anthropic's Usage Policy\b/i;

/** Whether the model or its provider declined to answer. An answer that ended normally or was aborted is none. */
export function refused(message: unknown): boolean {
  if (!isRecord(message) || message.role !== "assistant") return false;
  if (message.stopReason !== "error" && message.stopReason !== "toolUse") return false;
  const details = message.stopDetails;
  return (
    [message.rawStopReason, isRecord(details) ? details.type : undefined].some((name) => typeof name === "string" && withheld.test(name)) ||
    (typeof message.errorMessage === "string" && worded.test(message.errorMessage))
  );
}

/** Tells whether the run that ended last was refused. Asking the same again by itself would only be refused again. */
export function watchRefusals(api: Api): () => boolean {
  let last = false;
  api.on("agent_end", ({ messages }) => {
    last = refused(messages?.findLast((message) => isRecord(message) && message.role === "assistant"));
  });
  return () => last;
}
