#!/usr/bin/env node
// node scripts/security/check-round.mjs <n>
// Reads docs/security/round-<n>.json (the committed record of a review round) and fails unless:
// every piece was answered by the reviewer model with stopReason "stop", the piece count matches, the finding
// counts add up, and no HIGH or MEDIUM finding is still open.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { finish, repoRoot } from "../lib/run.mjs";

const round = process.argv[2] ?? "1";
const file = join(repoRoot, "docs", "security", `round-${round}.json`);
const problems = [];
if (!existsSync(file)) finish("check-round", [`docs/security/round-${round}.json is missing`]);
const record = JSON.parse(readFileSync(file, "utf8"));
if (typeof record.model !== "string" || record.model === "") problems.push("the record names no reviewer model");
if (!Array.isArray(record.pieces) || record.pieces.length === 0) problems.push("the record has no pieces");
for (const piece of record.pieces ?? []) {
	if (piece.answeredBy !== record.model) problems.push(`piece ${piece.id} was answered by ${piece.answeredBy}`);
	if (piece.stopReason !== "stop") problems.push(`piece ${piece.id} ended with ${piece.stopReason}`);
	if (piece.valid !== true) problems.push(`piece ${piece.id} is not valid`);
}
if (record.pieceCount !== (record.pieces ?? []).length) problems.push(`pieceCount ${record.pieceCount} differs from the ${(record.pieces ?? []).length} pieces recorded`);
const findings = record.findings ?? [];
const fromPieces = (record.pieces ?? []).reduce((sum, piece) => sum + (piece.findings ?? 0), 0);
if (fromPieces !== findings.length) problems.push(`the pieces report ${fromPieces} findings but ${findings.length} are listed`);
const counts = { HIGH: 0, MEDIUM: 0, LOW: 0 };
for (const finding of findings) {
	if (!(finding.severity in counts)) problems.push(`finding ${finding.id} has severity ${finding.severity}`);
	else counts[finding.severity]++;
	if (!["fixed", "closed", "open"].includes(finding.status)) problems.push(`finding ${finding.id} has status ${finding.status}`);
	if (finding.status !== "open" && String(finding.note ?? "").length < 10) problems.push(`finding ${finding.id} is ${finding.status} without a note (commit or reason)`);
	if (finding.status === "open" && finding.severity !== "LOW") problems.push(`${finding.severity} finding ${finding.id} is still open: ${finding.title}`);
}
for (const severity of Object.keys(counts)) if (record.counts?.[severity] !== counts[severity]) problems.push(`counts.${severity} is ${record.counts?.[severity]}, the list has ${counts[severity]}`);
finish("check-round", problems, `round ${round}: ${JSON.stringify(counts)}, pieces ${(record.pieces ?? []).length}`);
