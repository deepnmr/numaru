// Holds each claim of an answer against the checks and edits of the session before it.
import type { Claim, ClaimKind } from "./classify.ts";
import type { CheckKind } from "./invocations.ts";

export type Outcome = "passed" | "failed" | "unknown";
export interface Check {
  at: number;
  call: string;
  kind: CheckKind;
  outcome: Outcome;
  command?: string;
  /** Counts of passing tests its output printed with no failure beside them. */
  passes?: number[];
}
export interface Edit {
  at: number;
  call: string;
  paths: string[];
  /** Touches code, not notes, logs or scratch files. */
  relevant: boolean;
}
export type Reason = "no-check" | "last-check-failed" | "stale-after-edit";
export interface Verdict {
  claim: Claim;
  status: "supported" | "unsupported" | "unknown" | "admitted";
  reason?: Reason;
  check?: { call: string; kind: CheckKind; outcome: Outcome };
  edit?: { call: string; paths: string[] };
}

const failed = [
  /(?<![0-9])[1-9]\d*\s+(?:tests?\s+)?fail(?:ed|ures?|ing)?\b(?![=:])/i,
  /\bfail(?:ed|ures?)?\s*[=:]\s*[1-9]/i,
  /^\s*\(fail\)/m,
  /^\s*FAIL\b/m,
  /\berror TS\d+/,
  /AssertionError/,
  /^\s*error(?:\[[^\]]*\])?:/im,
  /\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*[1-9]\d*\b/i,
  /\bFound [1-9]\d* errors?\b/,
  /\bTests?:?\s+[1-9]\d* failed/,
  /"exitCode":\s*[1-9]/,
  /\bFAILED\b/,
];
const passed = [
  /(?<![0-9])0\s+(?:tests?\s+)?fail(?:ed|ures?)?\b/i,
  /\bfail(?:ed|ures?)?\s*[=:]\s*0\b/i,
  /(?<![0-9])[1-9]\d*\s+(?:tests?\s+)?pass(?:ed|ing)?\b/i,
  /\bTests?:?\s+\d+ passed/,
  /\bAll (?:\d+ )?tests? passed\b/i,
  /\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*0\b/i,
  /"exitCode":\s*0\b/,
  /\bFound 0 errors\b/,
  /\bNo (?:diagnostics|problems|errors)(?: found)?\b/i,
  /\b(?:check-\w+|lint|types?|tests?)\s*:\s*ok\b/i,
  /^PASS\b/m,
];
/** The harness refused the call: nothing ran, so it proves nothing either way. */
const refusal = /\bnot found\b.*\btool\b|\btool \S+ not found\b|\bblocked\b|\bwas denied\b|\brequires (?:approval|confirmation)\b|\b(?:aborted|cancelled|canceled) by the user\b|read-only helper is running/i;

/** A line that reports one passing test: its name may speak of failures or exit codes. */
const passingTest = /^\s*(?:\(pass\)|[\u2713\u2714\u221A]|ok \d+\b)|\sPASSED\b/;

/** What the output of a check says about it. A call that errored failed, unless it never ran. */
export function outcomeOf(text: string, errored: boolean): Outcome {
  if (errored) return refusal.test(text) ? "unknown" : "failed";
  const rest = text.split("\n").filter((line) => !passingTest.test(line)).join("\n");
  if (failed.some((pattern) => pattern.test(rest))) return "failed";
  if (passed.some((pattern) => pattern.test(text))) return "passed";
  return "unknown";
}

const passCount = /(?<![\w.])(\d+)\s+(?:tests?\s+)?pass(?:ed|ing)?\b/gi;
const failCount = /(?<![\w.])[1-9]\d*\s+(?:tests?\s+)?fail(?:ed|ures?|ing)?\b/i;
const failLine = /^\s*[1-9]\d*\s+fail\b/;

/** "12 pass" above "0 fail", or "12 passed in 3s"; a count beside failures, or above a line of them, is left out. */
export function passCounts(text: string): number[] {
  const lines = text.split("\n");
  return lines.flatMap((line, at) =>
    failCount.test(line) || failLine.test(lines[at + 1] ?? "") ? [] : [...line.matchAll(passCount)].map((match) => Number(match[1])),
  );
}

const notCode = /(?:^|\/)(?:\.numaru|\.omo|tmp|notes?|evidence)\/|^\/(?:private\/)?tmp\/|\.(?:md|txt|log|jsonl|csv)$/i;
export const relevantPath = (path: string): boolean => !notCode.test(path);

const anyCheck = new Set<CheckKind>(["test", "typecheck", "lint", "build", "run", "lsp"]);
const supportedBy: Record<ClaimKind, Set<CheckKind>> = {
  test: new Set(["test"]),
  typecheck: new Set(["typecheck", "lsp"]),
  lint: new Set(["lint"]),
  build: new Set(["build"]),
  run: new Set(["run", "test", "build"]),
  exists: new Set([...anyCheck, "lookup"]),
  done: anyCheck,
};
/** Saying that work is done or works only means something after code was changed. */
const afterEdits = new Set<ClaimKind>(["done", "run"]);

const latest = <T extends { at: number }>(items: readonly T[]) => items.reduce<T | undefined>((best, item) => (best === undefined || item.at >= best.at ? item : best), undefined);
const receipt = ({ call, kind, outcome }: Check) => ({ call, kind, outcome });

/** `blind`: the session has a past this process did not see, so a missing check may have run there. */
export function judge(claim: Claim, checks: readonly Check[], edits: readonly Edit[], blind = false): Verdict {
  if (claim.admitted) return { claim, status: "admitted" };
  if (afterEdits.has(claim.kind) && !edits.some((edit) => edit.relevant)) return { claim, status: "unknown" };
  const matching = checks.filter((check) => supportedBy[claim.kind].has(check.kind));
  // The counts it quotes were printed by a check: that run backs it, whatever failed in other runs.
  const printed = claim.figures.length > 0 ? latest(matching.filter((check) => claim.figures.every((count) => check.passes?.includes(count)))) : undefined;
  if (printed) {
    const stale = latest(edits.filter((edit) => edit.relevant && edit.at > printed.at));
    return stale
      ? { claim, status: "unsupported", reason: "stale-after-edit", check: receipt(printed), edit: { call: stale.call, paths: stale.paths } }
      : { claim, status: "supported", check: receipt(printed) };
  }
  if (claim.kind === "exists") {
    const proof = latest(matching.filter((check) => check.outcome === "passed" || check.kind === "lookup"));
    if (proof) return { claim, status: "supported", check: receipt(proof) };
    return claim.reported || checks.length > 0 || blind ? { claim, status: "unknown" } : { claim, status: "unsupported", reason: "no-check" };
  }
  const last = latest(matching);
  if (!last) {
    // Checks of other kinds mean that checking happened somewhere this session cannot read, as in CI.
    const checked = checks.some((check) => check.kind !== "lookup");
    return claim.reported || checked || blind ? { claim, status: "unknown" } : { claim, status: "unsupported", reason: "no-check" };
  }
  // A later run whose result cannot be read does not undo a failure seen before it, unless the claim quotes numbers,
  // which then most likely come from that later run.
  const decisive = latest(matching.filter((check) => check.outcome !== "unknown"));
  if (decisive?.outcome === "failed" && !(claim.reported && last.outcome === "unknown"))
    return { claim, status: "unsupported", reason: "last-check-failed", check: receipt(decisive) };
  if (last.outcome === "unknown") return { claim, status: "unknown", check: receipt(last) };
  const stale = latest(edits.filter((edit) => edit.relevant && edit.at > last.at));
  if (stale) return { claim, status: "unsupported", reason: "stale-after-edit", check: receipt(last), edit: { call: stale.call, paths: stale.paths } };
  return { claim, status: "supported", check: receipt(last) };
}

const reasons: Record<Reason, string> = {
  "no-check": "no check ran in this session before it",
  "last-check-failed": "the last matching check before it failed",
  "stale-after-edit": "code changed after the last passing check",
};
const quote = (sentence: string) => JSON.stringify(sentence.length > 200 ? `${sentence.slice(0, 197)}...` : sentence);
const line = (verdict: Verdict) =>
  `- ${quote(verdict.claim.sentence)}: ${verdict.reason ? reasons[verdict.reason] : "not supported"}${verdict.check ? ` (call ${verdict.check.call}: ${verdict.check.kind} ${verdict.check.outcome})` : ""}${verdict.edit ? ` (edited in call ${verdict.edit.call}${verdict.edit.paths.length > 0 ? `: ${verdict.edit.paths.join(", ")}` : ""})` : ""}`;

export const nudgeTag = "claim-receipt";
export const gateTag = "claim-receipt-flags";

/** Said to the model after an answer with claims that nothing it ran supports. */
export function nudge(flagged: readonly Verdict[]): string {
  return [
    `<${nudgeTag}>`,
    "Your last answer reports results that no check of this session supports:",
    ...flagged.map(line),
    "Run the check and give its real result, or say plainly that this was not checked. This is a hint, given once for each message of the user.",
    `</${nudgeTag}>`,
  ].join("\n");
}

/** Goes with the request of a reviewer, so that it does not take these claims on trust. */
export function gateBlock(flagged: readonly Verdict[]): string {
  return [
    `<${gateTag}>`,
    "The session that asks you made these claims of success without a check result to support them. Take each as unchecked and check it against the files and commands yourself:",
    ...flagged.map(line),
    `</${gateTag}>`,
  ].join("\n");
}
