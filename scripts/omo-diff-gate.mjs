#!/usr/bin/env node
// The gate for what numaru added or changed by itself, when a version is synchronized with OMO.
// What numaru has unchanged from OMO follows OMO's updates by the ordinary way and is not listed here: a version that
// takes only such updates has no record, and none is asked for. A record lists the items numaru changed on its own:
//   changedBy "numaru": OMO did not touch it. It goes in after a test of its own.
//   changedBy "both":   OMO changed it too. Only that part is compared, and the better side is chosen.
// An item with changedBy "omo" is passed over and named under `ordinary`: it needed no entry.
//   node scripts/omo-diff-gate.mjs check <record.json> --since-version <version>
//       sorts the commits since the last version first: one that names a ledger row of the synchronization is OMO's,
//       one without a row that touches the product is numaru's own. No own commit and no record: ORDINARY, exit 0.
//       UNCLASSIFIED, exit 0, when product files are changed but not committed or no earlier version commit is found.
//       An own commit without a record, or one that no item names under `commits`: STOP, exit 1.
//   node scripts/omo-diff-gate.mjs check <record.json>     judges a record that is there. 0: go on. 1: problems. 2: unreadable
//   node scripts/omo-diff-gate.mjs classify --since-version <version>     shows the sorting alone
//   node scripts/omo-diff-gate.mjs template                prints a record to fill in
// docs/OMO-KBSI-DIFF.md, "동기화에서 누마루가 바꾼 것", describes the record.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CRITERIA = ["accuracy", "safety", "accessibility", "cost", "compatibility"];
const SIDES = ["numaru", "omo"];
const VERDICTS = ["numaru", "omo", "equal", "unknown"];
const CHOICES = ["numaru", "omo", "combine", "hold"];

export const TEMPLATE = {
	numaru: "<version and commit of numaru>",
	omo: { from: "<commit the last synchronization ended at>", to: "<commit synchronized to now>" },
	items: [
		{
			id: "<short name>",
			what: "<what numaru added or changed by itself>",
			changedBy: "numaru",
			commits: ["<short hash of each commit of this item>"],
			evidence: { numaru: [{ command: "<the test of this item>", exit: 0 }] },
			choice: "numaru | hold",
			reason: "<what the test shows>",
		},
		{
			id: "<short name>",
			what: "<what both numaru and OMO changed, and how they differ>",
			changedBy: "both",
			input: "<the one task or input both sides were given>",
			budget: "<the one budget both sides had: model, tool calls, time>",
			criteria: { accuracy: "numaru | omo | equal | unknown", safety: "unknown", accessibility: "unknown", cost: "unknown", compatibility: "unknown" },
			evidence: { numaru: [{ path: "<file with the result>" }], omo: [{ command: "<what was run>", exit: 0 }] },
			choice: "numaru | omo | combine | hold",
			reason: "<why this choice follows from the criteria>",
			regression: "<for omo and combine: the test or check that guards what numaru had>",
			needs: "<for hold: what is missing>",
		},
	],
};

const filled = (value) => typeof value === "string" && value.trim() !== "" && !/^<.*>$/.test(value.trim());

/** Evidence counts when it can be looked at again: a file that is there, or a command with its exit code. A note alone is a claim. */
function evidenceOf(items, folder) {
	const problems = [];
	let [solid, failed] = [0, 0];
	for (const item of Array.isArray(items) ? items : []) {
		if (filled(item?.path)) {
			if (isAbsolute(item.path) ? existsSync(item.path) : existsSync(join(folder, item.path)) || existsSync(resolve(item.path))) solid++;
			else problems.push(`evidence file ${item.path} is not there`);
		} else if (filled(item?.command) && Number.isInteger(item.exit)) {
			solid++;
			if (item.exit !== 0) failed++;
		} else if (!filled(item?.note)) problems.push("an evidence entry is a path, a command with its exit code, or a note");
	}
	return { solid, failed, problems };
}

function judgeOwn(item, folder, say) {
	if (!["numaru", "hold"].includes(item.choice)) say("choice: what only numaru changed goes in (numaru) or waits (hold); there is no other side to choose");
	if (item.choice !== "numaru") return;
	const own = evidenceOf(item.evidence?.numaru, folder);
	for (const problem of own.problems) say(`evidence.numaru: ${problem}`);
	if (own.solid === 0) say("evidence.numaru: no test that can be looked at again (a file or a command with its exit code). Untested, it waits on hold");
	if (own.failed > 0) say("evidence.numaru: a test of this item failed; repair it or put the item on hold");
}

function judgeBoth(item, folder, say) {
	const criteria = item.criteria && typeof item.criteria === "object" ? item.criteria : {};
	for (const [name, verdict] of Object.entries(criteria)) {
		if (!CRITERIA.includes(name)) say(`criteria.${name}: the criteria are ${CRITERIA.join(", ")}`);
		else if (!VERDICTS.includes(verdict)) say(`criteria.${name}: one of ${VERDICTS.join(", ")}`);
	}
	if (item.choice === "hold") return;
	for (const side of SIDES) {
		const found = evidenceOf(item.evidence?.[side], folder);
		for (const problem of found.problems) say(`evidence.${side}: ${problem}`);
		if (found.solid === 0) say(`evidence.${side}: nothing that can be looked at again (a file or a command with its exit code). Without evidence of both sides the choice is hold`);
	}
	if (!filled(item.input)) say("input: both sides get the same task or input; name it");
	if (!filled(item.budget)) say("budget: both sides get the same budget; name it");
	const judged = CRITERIA.filter((name) => VERDICTS.includes(criteria[name]) && criteria[name] !== "unknown");
	if (judged.length === 0) say("criteria: none is judged. Judge at least one, or put the item on hold");
	const favours = (side) => judged.filter((name) => criteria[name] === side);
	const other = item.choice === "numaru" ? "omo" : "numaru";
	if (item.choice !== "combine") {
		if (criteria.safety === other) say(`criteria.safety favours ${other}, the choice is ${item.choice}: that gives up safety. Combine the two or hold`);
		if (judged.length > 0 && favours(item.choice).length === 0 && favours(other).length > 0) say(`every judged criterion that takes a side favours ${other}, the choice is ${item.choice}`);
	}
	if (item.choice !== "numaru" && !filled(item.regression)) say("regression: what is taken from omo needs the test or check that guards what numaru had");
}

function judgeItem(item, folder) {
	const problems = [];
	const say = (text) => problems.push(text);
	if (!filled(item.what)) say("what: say what numaru changed");
	if (!["numaru", "both"].includes(item.changedBy)) {
		say("changedBy: numaru (OMO did not touch it) or both");
		return problems;
	}
	if (!CHOICES.includes(item.choice)) {
		say(`choice: one of ${CHOICES.join(", ")}`);
		return problems;
	}
	if (!filled(item.reason)) say("reason: say why");
	if (item.choice === "hold" && !filled(item.needs)) say("needs: an item on hold names what is missing");
	if (item.changedBy === "numaru") judgeOwn(item, folder, say);
	else judgeBoth(item, folder, say);
	return problems;
}

/** Judges a whole record. A relative evidence path is looked for in `folder`, then in the working directory. */
export function judgeRecord(record, folder) {
	const problems = [];
	const chosen = Object.fromEntries(CHOICES.map((choice) => [choice, []]));
	if (!record || typeof record !== "object" || Array.isArray(record)) return { problems: [{ id: "record", text: "the record is one JSON object" }], chosen };
	if (!filled(record.numaru)) problems.push({ id: "record", text: "numaru: the version and commit" });
	if (!filled(record.omo?.from) || !filled(record.omo?.to)) problems.push({ id: "record", text: "omo.from and omo.to: the commits of OMO between which was synchronized" });
	if (!Array.isArray(record.items)) {
		problems.push({ id: "record", text: "items: the list of what numaru changed by itself. A version without such changes needs no record at all" });
		return { problems, chosen };
	}
	const seen = new Set();
	const ordinary = [];
	for (const [index, item] of record.items.entries()) {
		const id = filled(item?.id) ? item.id : `#${index + 1}`;
		if (item?.changedBy === "omo") {
			ordinary.push(id);
			continue;
		}
		if (!filled(item?.id)) problems.push({ id, text: "id: a short name" });
		else if (seen.has(id)) problems.push({ id, text: "id: used twice" });
		seen.add(id);
		const found = judgeItem(item ?? {}, folder);
		for (const text of found) problems.push({ id, text });
		if (found.length === 0) chosen[item.choice].push(id);
	}
	return { problems, chosen, ordinary };
}

/** A ledger row of the nightly synchronization, as its commits name it in brackets at the end of the subject: (L30-15), (O30-1 = H30-11). */
const ROW = /\b[A-Z]{1,2}\d{2,3}-\d+\b/g;
const PRODUCT = /^(?:src|skills|agents|native|third-party|bin)\//;

/**
 * Sorts the commits since the last version by what the nightly synchronization itself wrote down. A commit that names
 * a ledger row carries an update from OMO. One without a row that touches the product is numaru's own. The rest (docs,
 * tests, version files) is neither. `since` is the version being made: the range starts at the newest "Version ..."
 * commit of another version. Returns undefined when git or such a commit is missing.
 */
export function classify({ base, since, cwd = process.cwd() }) {
	const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	try {
		const from =
			base ??
			git("log", "--format=%H %s", "--grep=^Version ", "-n", "50")
				.split("\n")
				.find((line) => {
					const version = /^\S+ Version ([0-9][\w.-]*\w)/.exec(line)?.[1];
					return version !== undefined && version !== since;
				})
				?.split(" ")[0];
		if (!from) return undefined;
		const commits = [];
		for (const block of git("log", "--format=%x1e%h%x1f%s%x1f%b%x1f", "--name-only", `${from}..HEAD`).split("\x1e").slice(1)) {
			const [sha, subject, , files = ""] = block.split("\x1f");
			const rows = [...new Set([...subject.matchAll(/\(([^)]*)\)/g)].flatMap((group) => group[1].match(ROW) ?? []))];
			const product = files.split("\n").filter((file) => PRODUCT.test(file));
			commits.push({ sha, subject, rows, kind: rows.length > 0 ? "omo" : product.length > 0 ? "numaru" : "other" });
		}
		const uncommitted = git("status", "--porcelain", "-z", "--untracked-files=all").split("\0").map((line) => line.slice(3)).filter((file) => PRODUCT.test(file));
		return { from: git("rev-parse", "--short", from).trim(), commits, uncommitted };
	} catch {
		return undefined;
	}
}

/** The commits of numaru's own that no item of the record names. */
export function uncovered(sorted, record) {
	const named = (Array.isArray(record?.items) ? record.items : []).flatMap((item) => (Array.isArray(item?.commits) ? item.commits : [])).filter((sha) => typeof sha === "string" && sha.length >= 7);
	return sorted.commits.filter((commit) => commit.kind === "numaru" && !named.some((sha) => commit.sha.startsWith(sha) || sha.startsWith(commit.sha)));
}

const usage = "usage: omo-diff-gate.mjs check <record.json> [--since-version <version> | --base <commit>] | classify (--since-version <version> | --base <commit>) | template";

function main(argv) {
	const [command, ...rest] = argv;
	if (command === "template" && rest.length === 0) {
		console.log(JSON.stringify(TEMPLATE, null, "\t"));
		return 0;
	}
	const range = {};
	const plain = [];
	for (let index = 0; index < rest.length; index++) {
		if (rest[index] === "--since-version" && rest[index + 1]) range.since = rest[++index];
		else if (rest[index] === "--base" && rest[index + 1]) range.base = rest[++index];
		else plain.push(rest[index]);
	}
	const ranged = range.since !== undefined || range.base !== undefined;
	if (command === "classify" && ranged && plain.length === 0) {
		const sorted = classify(range);
		console.log(JSON.stringify(sorted ?? { classified: false }, null, 2));
		return sorted ? 0 : 2;
	}
	if (command !== "check" || plain.length !== 1) {
		console.error(usage);
		return 2;
	}
	const [file] = plain;
	const sorted = ranged ? classify(range) : undefined;
	const own = sorted ? sorted.commits.filter((commit) => commit.kind === "numaru") : [];
	const commits = sorted ? { since: sorted.from, omo: sorted.commits.filter((commit) => commit.kind === "omo").length, numaru: own.length, other: sorted.commits.filter((commit) => commit.kind === "other").length, uncommitted: sorted.uncommitted } : undefined;
	const limits = [];
	if (ranged && !sorted) limits.push("the commits since the last version could not be sorted (no git, an unknown --base, or no earlier \"Version ...\" commit): whether this version holds changes of numaru's own was not checked");
	if (sorted?.uncommitted.length) limits.push(`${sorted.uncommitted.length} product file(s) are changed but not committed and belong to no commit that could be sorted`);
	if (sorted?.commits.some((commit) => commit.kind === "omo")) limits.push("a commit that names a ledger row counts as an update from OMO; whether numaru had changed that part itself before (both changed) is not seen here and stays with the one who writes the record");

	for (const limit of limits) console.error(`limit: ${limit}`);

	if (ranged && !existsSync(file)) {
		if (own.length === 0) {
			console.log(JSON.stringify({ record: null, verdict: sorted && sorted.uncommitted.length === 0 ? "ORDINARY" : "UNCLASSIFIED", commits, limits, problems: [] }, null, 2));
			return 0;
		}
		const problems = own.map((commit) => ({ id: commit.sha, text: `"${commit.subject}" changes the product and names no ledger row: it counts as numaru's own. Write ${file} and name the commit in an item (commits); an update from OMO whose commit forgot its row goes into an item with changedBy "omo"` }));
		console.log(JSON.stringify({ record: null, verdict: "STOP", commits, limits, problems }, null, 2));
		console.error(`STOP: ${own.length} commit(s) of numaru's own and no record. node scripts/omo-diff-gate.mjs template > ${file}`);
		return 1;
	}
	let record;
	try {
		record = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		console.error(`${file}: ${error.message}\nWithout --since-version the check takes a record that is there; a version that changes nothing of numaru's own needs none.`);
		return 2;
	}
	const { problems, chosen, ordinary = [] } = judgeRecord(record, dirname(resolve(file)));
	if (sorted) for (const commit of uncovered(sorted, record)) problems.push({ id: commit.sha, text: `"${commit.subject}" changes the product and names no ledger row, and no item of the record names it (commits); an update from OMO whose commit forgot its row goes into an item with changedBy "omo"` });
	console.log(JSON.stringify({ record: file, verdict: problems.length > 0 ? "STOP" : "GO", include: chosen.numaru, take: [...chosen.omo, ...chosen.combine], hold: chosen.hold, ordinary, ...(ranged ? { commits, limits } : {}), problems }, null, 2));
	if (problems.length > 0) console.error(`STOP: ${problems.length} problem(s). The version waits until each item named is settled or put on hold; on hold, that item alone stays out and the rest goes on.`);
	return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
