import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CODES, blocks } from "./codes.mjs";
import { Refused, sha256 } from "./keep.mjs";

const levels = ["blocker", "major", "minor"];
const integrity = new Set(["missing_closing_section", "missing_citation_section", "broken_asset_reference", "missing_required_section", "missing_promised_deliverable", "meaning_drift_confirmed", "unbound_sentence", "source_outside_floor", "polish_diff_fail"]);
const hard = ({ code, severity }) => severity === "blocker" || integrity.has(code) || (Object.hasOwn(CODES, code) && blocks(code));
function read(file) {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		if (!(error instanceof SyntaxError || error.code)) throw error;
		throw new Refused(`${file}: ${error.message}`);
	}
}
function defectsIn(file) {
	const data = read(file);
	const rows = Array.isArray(data) ? data : data?.defects;
	if (!Array.isArray(rows) || data.unverified?.length) throw new Refused(`${file}: incomplete defect record`);
	for (const row of rows) {
		if (typeof row?.code !== "string" || !row.code.trim() || !levels.includes(row.severity)) throw new Refused(`${file}: expected code and severity for each defect`);
	}
	return rows;
}
const natural = (n) => Number.isSafeInteger(n) && n >= 0;
function restore(file, now) {
	if (!existsSync(file)) return { startedAt: now, history: [], stalls: 0 };
	const state = read(file);
	const valid = (entry) => /^[a-f0-9]{64}$/.test(entry?.signature) && Array.isArray(entry.counts) && entry.counts.length === 3 && entry.counts.every(natural);
	if (!natural(state?.startedAt) || state.startedAt > now || !natural(state.stalls) || !Array.isArray(state.history) || state.history.length > 4 || !state.history.every(valid) || !["block", "deliver", "repair"].includes(state.decision?.action)) throw new Refused(`${file}: invalid repair history`);
	return state;
}
function improved(counts, last) {
	if (!last) return true;
	const changed = counts.findIndex((count, index) => count !== last.counts[index]);
	return changed >= 0 && counts[changed] < last.counts[changed];
}
export function repair(task, { defects, artifactBytes = 0, renders = 0 }) {
	const file = join(task, "repair-state.json");
	const now = Date.now();
	const state = restore(file, now);
	const residual = defects.flatMap(defectsIn);
	const counts = levels.map((level) => residual.filter((one) => one.severity === level).length);
	const signature = sha256(JSON.stringify(residual.map(({ code, severity, location, sentence, message, target }) => JSON.stringify([code, severity, location ?? sentence ?? message, target])).sort()));
	const { history } = state;
	const stopped = state.decision && state.decision.action !== "repair";
	if (!stopped) state.stalls = improved(counts, history.at(-1)) ? 0 : state.stalls + 1;
	let reason;
	if (!residual.length) reason = "clean";
	else if (stopped) reason = state.decision.reason === "clean" ? "closed" : state.decision.reason;
	else if (history.some((item) => item.signature === signature)) reason = "oscillation";
	else if (state.stalls >= 2) reason = "plateau";
	else if (history.length >= 3) reason = "max_attempts";
	else if (now - state.startedAt >= 900000) reason = "wall_clock";
	const usable = natural(Number(artifactBytes)) && Number(artifactBytes) >= 512 && natural(Number(renders)) && Number(renders) >= 1;
	const blocking = residual.filter(hard).map((one) => one.code);
	const action = !reason ? "repair" : residual.length && (blocking.length || !usable) ? "block" : "deliver";
	if (!stopped) history.push({ signature, counts });
	state.decision = { action, reason: reason ?? "within_budget", attempts: history.length, stalls: state.stalls, blocking, residual };
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify(state, null, 2) + "\n");
	renameSync(temp, file);
	return state.decision;
}
