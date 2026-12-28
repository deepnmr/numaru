// The last checkpoint of a run needs proof in a fixed form. All defects are named at once.
import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isRecord } from "../core/private-files.ts";
import { UlwError } from "./store.ts";

const accepts: Record<string, readonly string[]> = {
  cli: ["cli-transcript", "log"],
  tmux: ["cli-transcript", "log"],
  http: ["http-dump"],
  browser: ["screenshot", "image"],
  gui: ["screenshot", "image"],
  data: ["data-diff"],
};
const kinds = [...new Set(Object.values(accepts).flat())];
export const reviewers = ["agent:review", "category:review", "category:deep", "category:default"];
const empty = /^(?:<replace:[^>]*>|placeholder|todo|tbd|n\/a|stub)$/i;

export function checkGate(input: unknown, cwd: string, attemptDir: string): { totalCriteria: number; passCount: number } {
  const defects = new Map<string, string>();
  const bad = (field: string, message: string) => void (defects.has(field) || defects.set(field, message));
  const part = (value: unknown, field: string): Record<string, unknown> => {
    if (isRecord(value)) return value;
    bad(field, "is missing");
    return {};
  };
  const text = (value: unknown, field: string): string => {
    const found = typeof value === "string" ? value.trim() : "";
    if (!found) bad(field, "must be a non-empty text");
    else if (empty.test(found)) bad(field, "still holds a placeholder");
    return found;
  };
  const rows = (value: unknown, field: string): unknown[] => {
    if (Array.isArray(value) && value.length > 0) return value;
    bad(field, "must hold at least one entry");
    return [];
  };
  const same = (value: unknown, expected: unknown, field: string) => {
    if (value !== expected) bad(field, `must be ${JSON.stringify(expected)}`);
  };
  const none = (value: unknown, field: string) => {
    if (!Array.isArray(value) || value.length > 0) bad(field, "must be an empty list");
  };
  const count = (value: unknown, field: string): number => {
    if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
    bad(field, "must be a number");
    return 0;
  };
  const file = (value: unknown, field: string) => {
    const path = text(value, field);
    if (!path || defects.has(field)) return;
    const full = resolve(cwd, path);
    const rel = relative(resolve(cwd, attemptDir), full);
    if (!existsSync(full) || !statSync(full).isFile()) bad(field, `does not exist: ${path}`);
    else if (statSync(full).size === 0) bad(field, `is empty: ${path}`);
    else if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) bad(field, `must be in ${attemptDir}`);
  };

  const gate = part(isRecord(input) && "qualityGate" in input ? input.qualityGate : input, "gate");
  const known = ["manualQa", "gateReview", "iteration", "criteriaCoverage"];
  for (const key of Object.keys(gate)) if (!known.includes(key)) bad(key, "is not a section of the gate");

  const qa = part(gate.manualQa, "manualQa");
  same(qa.by, "main-session", "manualQa.by");
  same(qa.status, "passed", "manualQa.status");
  text(qa.evidence, "manualQa.evidence");
  const artifacts = new Map<string, string>();
  rows(qa.artifactRefs, "manualQa.artifactRefs").forEach((row, i) => {
    const at = `manualQa.artifactRefs[${i}]`;
    const ref = part(row, at);
    const id = text(ref.id, `${at}.id`);
    if (artifacts.has(id)) bad(`${at}.id`, `repeats ${id}`);
    if (!kinds.includes(String(ref.kind))) bad(`${at}.kind`, `must be one of ${kinds.join(", ")}`);
    artifacts.set(id, String(ref.kind));
    text(ref.description, `${at}.description`);
    file(ref.path, `${at}.path`);
  });
  const uses = (value: unknown, field: string): string[] =>
    rows(value, field).flatMap((id) => {
      const kind = artifacts.get(String(id));
      if (kind === undefined) bad(field, `names an unknown artifact: ${String(id)}`);
      return kind === undefined ? [] : [kind];
    });
  rows(qa.surfaceEvidence, "manualQa.surfaceEvidence").forEach((row, i) => {
    const at = `manualQa.surfaceEvidence[${i}]`;
    const item = part(row, at);
    for (const key of ["id", "criterionRef", "invocation"]) text(item[key], `${at}.${key}`);
    same(item.verdict, "passed", `${at}.verdict`);
    const allowed = accepts[String(item.surface)];
    if (!allowed) bad(`${at}.surface`, `must be one of ${Object.keys(accepts).join(", ")}`);
    for (const kind of uses(item.artifactRefs, `${at}.artifactRefs`))
      if (allowed && kinds.includes(kind) && !allowed.includes(kind))
        bad(`${at}.artifactRefs`, `surface ${String(item.surface)} accepts ${allowed.join(", ")}, not ${kind}`);
  });
  rows(qa.adversarialCases, "manualQa.adversarialCases").forEach((row, i) => {
    const at = `manualQa.adversarialCases[${i}]`;
    const item = part(row, at);
    for (const key of ["id", "criterionRef", "scenario", "expectedBehavior"]) text(item[key], `${at}.${key}`);
    if (item.verdict === "not_applicable") text(item.reason, `${at}.reason`);
    else same(item.verdict, "passed", `${at}.verdict`);
    uses(item.artifactRefs, `${at}.artifactRefs`);
  });

  const review = part(gate.gateReview, "gateReview");
  if (!reviewers.includes(String(review.by))) bad("gateReview.by", `must be one of ${reviewers.join(", ")}`);
  same(review.recommendation, "APPROVE", "gateReview.recommendation");
  file(review.reportPath, "gateReview.reportPath");
  text(review.evidence, "gateReview.evidence");
  none(review.blockers, "gateReview.blockers");

  const iteration = part(gate.iteration, "iteration");
  same(iteration.fullRerun, true, "iteration.fullRerun");
  same(iteration.status, "passed", "iteration.status");
  for (const command of rows(iteration.rerunCommands, "iteration.rerunCommands")) text(command, "iteration.rerunCommands");
  text(iteration.evidence, "iteration.evidence");

  const coverage = part(gate.criteriaCoverage, "criteriaCoverage");
  const totalCriteria = count(coverage.totalCriteria, "criteriaCoverage.totalCriteria");
  const passCount = count(coverage.passCount, "criteriaCoverage.passCount");
  if (passCount < totalCriteria) bad("criteriaCoverage.passCount", "must cover totalCriteria");
  for (const key of ["originalIntent", "desiredOutcome", "userOutcomeReview"]) text(coverage[key], `criteriaCoverage.${key}`);
  for (const name of rows(coverage.adversarialClassesCovered, "criteriaCoverage.adversarialClassesCovered"))
    text(name, "criteriaCoverage.adversarialClassesCovered");

  if (defects.size > 0) {
    const shown = [...defects].slice(0, 25).map(([field, message]) => `- ${field} ${message}`);
    throw new UlwError(
      "ULW_GATE_INVALID",
      `The final gate has ${defects.size} defect(s):\n${shown.join("\n")}${defects.size > 25 ? "\n- and more" : ""}`,
    );
  }
  return { totalCriteria, passCount };
}

export function gateTemplate(attemptDir: string, criteria: number) {
  const fill = (what: string) => `<replace:${what}>`;
  return {
    manualQa: {
      by: "main-session",
      status: "passed",
      evidence: fill("what you ran yourself"),
      surfaceEvidence: [
        {
          id: "surface-1",
          criterionRef: fill("criterion id"),
          surface: "cli",
          invocation: fill("exact command"),
          verdict: "passed",
          artifactRefs: ["artifact-1"],
        },
      ],
      adversarialCases: [
        {
          id: "case-1",
          criterionRef: fill("criterion id"),
          scenario: fill("what could go wrong"),
          expectedBehavior: fill("what must happen"),
          verdict: "passed",
          artifactRefs: ["artifact-1"],
        },
      ],
      artifactRefs: [
        { id: "artifact-1", kind: "cli-transcript", description: fill("what it shows"), path: `${attemptDir}/transcript.txt` },
      ],
    },
    gateReview: {
      by: "agent:review",
      recommendation: "APPROVE",
      reportPath: `${attemptDir}/review.md`,
      evidence: fill("what the reviewer checked"),
      blockers: [],
    },
    iteration: { fullRerun: true, status: "passed", rerunCommands: [fill("command")], evidence: fill("result") },
    criteriaCoverage: {
      totalCriteria: criteria,
      passCount: criteria,
      originalIntent: fill("what the user asked"),
      desiredOutcome: fill("what must be true now"),
      userOutcomeReview: fill("how the artifacts show it"),
      adversarialClassesCovered: [fill("class, or none-applicable: reason")],
    },
  };
}
