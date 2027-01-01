import type { Api } from "../contract.ts";
import type { Changes, Repo } from "./repo.ts";
import { isRecord } from "../core/private-files.ts";
import { headerPattern, MemoryError, secretLike, shortHash } from "./files.ts";
import { provenanceLine } from "./receipt-key.ts";

export type Receipt =
  | { readonly source: "user"; readonly proposal: string; readonly reply: string }
  | { readonly source: "agent"; readonly downgraded: boolean }
  | { readonly source: "inferred" };

// Deliberately small: no fuzzy matching, substrings, Unicode folding or multi-line answers.
const replies = new Set(["yes", "ok", "okay", "yes please", "go ahead", "do it", "yes delete it", "네", "예", "좋아요", "응", "진행해", "진행해 주세요"]);
function answer(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 80 || !/^ *[a-zA-Z가-힣]+(?: +[a-zA-Z가-힣]+)*[.!]? *$/u.test(value)) return;
  const phrase = value.trim().toLowerCase().replace(/[.!]$/, "").replace(/ +/g, " ");
  return replies.has(phrase) ? phrase : undefined;
}

function singleText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.length !== 1) return;
  const part: unknown = content[0];
  return isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : undefined;
}

type Proposal = { readonly session: string; readonly proposal: string };
type Exchange = Proposal & { readonly reply: string };

// Branch history loses origin. Join the live interactive input to its actual prompt and user
// message, only immediately after a completed assistant turn. Never retain proposal text.
export function observeReplies(api: Api) {
  let last: Proposal | undefined;
  let settled: Proposal | undefined;
  let input: Exchange | undefined;
  let prompt: Exchange | undefined;
  let current: Exchange | undefined;
  const clear = () => { last = settled = input = prompt = current = undefined; };
  api.on("session_start", clear);
  api.on("session_shutdown", clear);
  api.on("session_compact", clear);
  // The proposal stays on the branch that was left; an answer on the new one is not about it.
  api.on("session_tree", clear);
  api.on("agent_settled", ({ aborted }) => {
    const proposal = last;
    clear();
    if (!aborted) settled = proposal;
  });
  api.on("input", (event, context) => {
    const proposal = settled;
    clear();
    if (proposal && context.ui.hasUI && event.source === "interactive" && !event.streamingBehavior && answer(event.text))
      input = { ...proposal, reply: event.text };
  });
  api.on("before_agent_start", (event) => {
    const pending = input;
    clear();
    if (pending && event.prompt === pending.reply) prompt = pending;
  });
  api.on("message_end", ({ message }, context) => {
    if (current && message.role === "assistant" && "stopReason" in message && message.stopReason === "toolUse") return;
    const pending = prompt;
    clear();
    const session = context.session.id();
    if (!session || !context.ui.hasUI) return;
    const value = singleText(message.content);
    if (message.role === "assistant" && "stopReason" in message && message.stopReason === "stop" && value?.trim() && !secretLike(value))
      last = { session, proposal: shortHash(value.trim().replace(/\s+/g, " "), 16) };
    if (message.role === "user" && pending?.session === session && value === pending.reply) current = pending;
  });
  return (): Exchange | undefined => current;
}

export function resolveReceipt(args: Readonly<Record<string, unknown>>, exchange: Exchange | undefined, session: string | undefined): Receipt {
  if (args.source === "agent") return { source: "agent", downgraded: false };
  if (args.source !== "user") return { source: "inferred" };
  const reply = answer(args.user_quote);
  if (reply && exchange && session === exchange.session && reply === answer(exchange.reply))
    return { source: "user", proposal: exchange.proposal, reply };
  return { source: "agent", downgraded: true };
}

export function receiptTrailers(receipt: Receipt): Record<string, string> {
  const fields: Record<string, string> = { "Numaru-Claim-Source": receipt.source };
  if (receipt.source === "user") {
    fields["Numaru-Claim-Proposal"] = receipt.proposal;
    fields["Numaru-Claim-Reply"] = receipt.reply;
  } else if (receipt.source === "agent" && receipt.downgraded) fields["Numaru-Claim-Downgraded"] = "true";
  return fields;
}

/** Track original paths across patch steps, never a stamp supplied by a hunk. */
export class EditPlan extends Map<string, string | null> {
  readonly #sources = new Map<string, string>();

  move(from: string, to: string, text: string): void {
    this.#sources.set(to, this.source(from));
    this.set(from, null);
    this.set(to, text);
  }

  override set(path: string, text: string | null): this {
    if (text === null) this.#sources.delete(path);
    return super.set(path, text);
  }

  source(path: string): string {
    return this.#sources.get(path) ?? path;
  }
}

export function stampChanges(repo: Repo, plan: Changes, origin?: Receipt | WorktreeSnapshot): Changes {
  const changes: Changes = new Map([...plan].filter(([path, text]) => (repo.read(path) ?? null) !== text));
  const receipt = origin instanceof WorktreeSnapshot ? undefined : origin;
  // Only exact moves and unchanged files from the pinned worktree commit carry their original stamp.
  const removed = plan instanceof EditPlan ? undefined : new Set([...changes].flatMap(([path, text]) => text === null ? [repo.read(path)] : []));
  for (const [path, text] of changes) {
    if (text === null) continue;
    if (origin instanceof WorktreeSnapshot && origin.allows(path, text)) continue;
    const source = plan instanceof EditPlan ? plan.source(path) : path;
    const prior = repo.read(source);
    if ((removed?.delete(text) || (source !== path && text === prior)) && provenanceLine(text) !== "") continue;
    changes.set(path, stamp(text, prior, receipt));
  }
  return changes;
}

export function stamp(text: string, prior: string | undefined, receipt?: Receipt): string {
  const old = prior && provenanceLine(prior);
  const line = provenanceLine(text);
  if (line !== undefined && (!line || line !== old)) throw new MemoryError("Only the memory tool can set provenance.");
  if (!receipt && !line) return text;
  const header = headerPattern.exec(text)?.[1];
  if (!header) return text;
  const value = receipt?.source === "user" ? `user reply to ${receipt.proposal} (reference only)`
    : old?.startsWith("provenance: user") || old === "provenance: mixed" ? "mixed" : receipt?.source ?? "mixed";
  const next = `provenance: ${value}`;
  if (line) return text.replace(/^provenance: .*$/m, next);
  const end = text.indexOf("\n") + 1 + header.length;
  return text.slice(0, end) + "\n" + next + text.slice(end);
}

/** A migration copies committed bytes, never a caller-supplied claim or a fresh user receipt. */
export class WorktreeSnapshot {
  readonly #files: ReadonlyMap<string, string>;

  constructor(from: Repo, head: string) {
    this.#files = from.texts(head, [...from.tree(head).keys()]);
  }

  files() {
    return this.#files.entries();
  }

  allows(path: string, text: string): boolean {
    if (this.#files.get(path) !== text) return false;
    const line = provenanceLine(text);
    return line === undefined || /^provenance: (?:inferred|agent|mixed|user reply to [0-9a-f]{16} \(reference only\))$/.test(line);
  }
}
