// Claim receipts: after a final answer, what it claims (tests pass, it is done, it exists) is held against the checks
// this session really ran. By default nothing reaches the model; every verdict is only written into the session, so
// that its precision can be judged first. With claims.nudge the model hears of unsupported claims once for each message
// of the user, and a reviewer gets the claims of the session that are still unsupported with its request: a task or
// workflow node with the agent or category review, and the final gate of a ulw-loop run through its form.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FeatureModule, TextPart } from "../contract.ts";
import { memoryRole } from "../core/launch.ts";
import { isRecord } from "../core/private-files.ts";
import { claims as findClaims } from "./classify.ts";
import { kinds, type CheckKind, type Project } from "./invocations.ts";
import { gateBlock, gateTag, judge, nudge, nudgeTag, outcomeOf, passCounts, relevantPath, type Check, type Edit, type Verdict } from "./match.ts";

export const verdictEntry = "numaru:claims";
export const nudgeMessage = "numaru:claim-receipt";
/** Flagged claims handed to a reviewer: the latest ones that nothing supports yet. */
const maxFlags = 20;
const maxKept = 200;
const lookupTools = new Set(["read", "grep", "find", "ls", "glob", "code_definition", "code_references", "code_symbols", "code_search"]);
const editTools = new Set(["write", "edit"]);

/** What the claims feature offers other features: claims of this session that nothing supports, judged again now. */
export interface ClaimsService {
  flagged(): Verdict[];
}

const textOf = (content: readonly TextPart[] | unknown): string =>
  Array.isArray(content) ? content.map((part: unknown) => (isRecord(part) && typeof part.text === "string" ? part.text : "")).join("\n") : "";

function projectOf(cwd: string): Project {
  try {
    const value: unknown = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
    const scripts = isRecord(value) && isRecord(value.scripts) ? value.scripts : {};
    return { scripts: Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string")), folder: cwd };
  } catch {
    return { scripts: {}, folder: cwd };
  }
}

export const claims: FeatureModule = {
  name: "claims",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        nudge: {
          type: "boolean",
          description: "Tell the model of claims in its answer that no check of the session supports, and hand them to reviewers; off, verdicts are only written into the session",
        },
      },
    },
    defaults: { nudge: false },
  },
  setup(api, shared) {
    const surfaced = () => shared.settings<{ nudge: boolean }>("claims").nudge === true;
    let order = 0;
    let checks: Check[] = [];
    let edits: Edit[] = [];
    const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
    /** One for each message of the user; a hint is given once in each. */
    let epoch = 0;
    let nudgedEpoch = -1;
    // Kept across messages of the user: a review is mostly asked for in a message after the work it judges.
    let kept: Verdict[] = [];
    let answer: unknown;
    let blind = false;
    const keep = (verdicts: readonly Verdict[]) => {
      const same = (a: Verdict, b: Verdict) => a.claim.kind === b.claim.kind && a.claim.sentence === b.claim.sentence;
      kept = [...kept.filter((old) => !verdicts.some((verdict) => same(old, verdict))), ...verdicts].slice(-maxKept);
    };
    /** A claim that a later check supports, or that later edits make unknown, is no longer handed on. */
    const flagged = () =>
      kept
        .map((verdict) => judge(verdict.claim, checks, edits, blind))
        .filter((verdict) => verdict.status === "unsupported")
        .slice(-maxFlags);
    shared.provide<ClaimsService>("claims", { flagged });

    api.on("session_start", (_event, context) => {
      order = 0;
      checks = [];
      edits = [];
      calls.clear();
      kept = [];
      nudgedEpoch = -1;
      blind = context.session.messages().length > 0 && !replay(context.session.file());
    });
    api.on("input", (event) => {
      if (event.source !== "extension") epoch++;
      return undefined;
    });
    api.on("session_compact", () => {
      nudgedEpoch = -1;
    });
    api.on("message_end", (event) => {
      if (event.message.role === "assistant") answer = event.message.content;
    });

    const toReviewer = (target: Record<string, unknown>, flags: readonly Verdict[], ...roles: unknown[]) => {
      if (!roles.includes("review") || typeof target.prompt !== "string" || target.prompt.includes(`<${gateTag}>`)) return;
      target.prompt = `${target.prompt}\n\n${gateBlock(flags)}`;
    };
    api.on("tool_call", (event) => {
      calls.set(event.toolCallId, { name: event.toolName, input: event.input });
      if (!surfaced() || (event.toolName !== "task" && event.toolName !== "workflow")) return undefined;
      const flags = flagged();
      if (flags.length === 0) return undefined;
      // The engine lets a hook change the arguments of a call in place.
      if (event.toolName === "task" && Array.isArray(event.input.tasks))
        for (const item of event.input.tasks) if (isRecord(item)) toReviewer(item, flags, item.agent, item.category);
      const definition = event.input.definition;
      if (event.toolName === "workflow" && isRecord(definition) && Array.isArray(definition.nodes))
        for (const item of definition.nodes) if (isRecord(item)) toReviewer(item, flags, item.subagent_type, item.category);
      return undefined;
    });

    /** Takes up the calls of a session that was there before this process, from its file. False when it cannot be read. */
    function replay(file: string | undefined): boolean {
      if (!file) return false;
      let lines: string[];
      try {
        lines = readFileSync(file, "utf8").split("\n");
      } catch {
        return false;
      }
      for (const line of lines) {
        let entry: unknown;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (isRecord(entry) && entry.type === "custom" && entry.customType === verdictEntry && isRecord(entry.data) && Array.isArray(entry.data.verdicts))
          keep(
            (entry.data.verdicts as Verdict[])
              .filter((verdict) => isRecord(verdict) && verdict.status === "unsupported" && isRecord(verdict.claim))
              // Verdicts written before claims kept their counts have none.
              .map((verdict) => ({ ...verdict, claim: { ...verdict.claim, figures: Array.isArray(verdict.claim.figures) ? verdict.claim.figures : [] } })),
          );
        const message = isRecord(entry) && entry.type === "message" && isRecord(entry.message) ? entry.message : undefined;
        if (message?.role === "assistant" && Array.isArray(message.content))
          for (const part of message.content)
            if (isRecord(part) && part.type === "toolCall" && typeof part.id === "string")
              calls.set(part.id, { name: String(part.name), input: isRecord(part.arguments) ? part.arguments : {} });
        if (message?.role === "toolResult" && typeof message.toolCallId === "string")
          record({ toolName: String(message.toolName), toolCallId: message.toolCallId, content: message.content, isError: message.isError === true });
      }
      return true;
    }
    api.on("tool_result", (event) => {
      record(event);
      if (event.toolName !== "ulw_loop" || event.isError || !isRecord(event.input) || event.input.op !== "gate_template" || !surfaced()) return undefined;
      const flags = flagged();
      if (flags.length === 0) return undefined;
      const text = `For the review of this gate: a task or workflow node with the agent or category review gets this block with its prompt by itself; put it word for word into the prompt of any other reviewer.\n${gateBlock(flags)}`;
      return { content: [...event.content, { type: "text" as const, text }] };
    });
    function record(event: { toolName: string; toolCallId: string; input?: unknown; content: unknown; isError: boolean }): void {
      const input = calls.get(event.toolCallId)?.input ?? (isRecord(event.input) ? event.input : {});
      calls.delete(event.toolCallId);
      const at = ++order;
      const call = event.toolCallId;
      const text = textOf(event.content);
      const passes = event.toolName === "bash" ? passCounts(text) : [];
      const add = (kind: CheckKind, outcome: Check["outcome"], command?: string) =>
        checks.push({ at, call, kind, outcome, ...(command === undefined ? {} : { command: command.slice(0, 200) }), ...(kind === "test" && passes.length > 0 ? { passes } : {}) });
      if ((event.toolName === "bash" || event.toolName === "bg_run") && typeof input.command === "string") {
        const cwd = typeof input.cwd === "string" ? input.cwd : api.context().session.cwd();
        for (const kind of kinds(input.command, projectOf(cwd)))
          if (kind === "lookup") add(kind, event.isError ? "unknown" : "passed", input.command);
          // A command in the background has no result yet.
          else add(kind, event.toolName === "bg_run" ? "unknown" : outcomeOf(text, event.isError), input.command);
      } else if (lookupTools.has(event.toolName)) add("lookup", event.isError ? "unknown" : "passed");
      else if (event.toolName === "code_diagnostics") add("lsp", /not confirmed/i.test(text) ? "unknown" : outcomeOf(text, event.isError));
      else if (editTools.has(event.toolName) && !event.isError) {
        const paths = [input.path, input.file_path].filter((path): path is string => typeof path === "string");
        edits.push({ at, call, paths, relevant: paths.length === 0 || paths.some(relevantPath) });
      }
    }

    api.on("agent_before_settle", (event) => {
      if (event.outcome !== undefined && event.outcome !== "completed") return undefined;
      // A job over the memory answers no person.
      if (process.env[memoryRole]) return undefined;
      const content = answer;
      answer = undefined;
      if (Array.isArray(content) && content.some((part: unknown) => isRecord(part) && part.type === "toolCall")) return undefined;
      const found = findClaims(textOf(content));
      if (found.length === 0) return undefined;
      const verdicts = found.map((claim) => judge(claim, checks, edits, blind));
      const unsupported = verdicts.filter((verdict) => verdict.status === "unsupported");
      const nudged = unsupported.length > 0 && nudgedEpoch !== epoch && surfaced();
      if (nudged) nudgedEpoch = epoch;
      keep(unsupported);
      const drafts: unknown[] = [{ type: "custom", customType: verdictEntry, data: { version: 1, epoch, flagged: unsupported.length > 0, nudged, verdicts } }];
      if (nudged) drafts.push({ type: "custom_message", customType: nudgeMessage, content: nudge(unsupported), display: true, details: { tag: nudgeTag, flagged: unsupported } });
      api.emit("claims_judged", { epoch, claims: verdicts.length, flagged: unsupported.length, nudged });
      // The engine writes these entries at the same boundary, before the run settles.
      return { entries: [...(event.entries ?? []), ...drafts] };
    });
  },
};
