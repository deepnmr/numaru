#!/usr/bin/env node
// Holds a report against copies of its sources.
//   keep <task folder> <address or file>... [--text <file with its text>] [--replace]     copies become S1, S2, ...
//   keep <task folder> [--replace] -- <command> [arguments]                                the output of a command is a source
//   source refresh <task folder> S<n> <original target> [--text <file>] [--observed-at <ISO>]
//   claims index <task folder>
//   fact export <task folder> --out <chart.csv>
//   repair decide <task folder> --defects <file>... [--artifact-bytes <n> --renders <n>]
//   check <task folder> <report.md or .html>                                              numbers, dates and quotations
//   read <task folder> <report> --by <who read it> [--tier strong] <answers>...           what a reader found in reading.md
//   handover <task folder> <file> [--from <checked report>] [--unread "<why>"]            whether this file may go out
//   polish <task folder> <report> <edits.json> [--out <file>]                              corrections of language, one by one
//   fact add <task folder> --source S<n> --find "<words before the number>" --label <label> [--unit-expected <unit>]
//   fact add <task folder> --assumed <value> --unit <unit|null> --rationale "<why>" --label <label>
//   fact quote <task folder> --source S<n> --match "<words>" --label <label> [--cut-from "<w>" --cut-to "<w>"]
//   fact derive <task folder> --formula "F1 - F2" --unit <unit|null> --label <label> [--digits <n>]
//   fact retract <task folder> <id> --reason "<why>" [--replacement <id>]
//   fact list <task folder>
//   fact fill <task folder> <report with {{F1:label}}> --out <report>                      all placeholders, or nothing
//   fact verify <task folder> <report>                                                     the file against the ledger
//   probe <page.html> <its text>                                                           numbers a conversion changed
// check, read and handover run only when the "## Faithful to" block of <task folder>/brief.md is settled; keep never waits.
// Exit code 0: in order. 1: something has to be repaired first. 2: called wrongly.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { indexClaims } from "./lib/bindings.mjs";
import { repair } from "./lib/repair.mjs";
import { settled } from "./lib/brief.mjs";
import { check } from "./lib/check.mjs";
import { line as defectLine } from "./lib/codes.mjs";
import { probe } from "./lib/conversion.mjs";
import { isAddress, keep, Refused, sha256, sourcesOf, take } from "./lib/keep.mjs";
import { addAssumed, addMeasured, addQuote, derive, exportChart, refreshSource, fill, hasLedger, LedgerRefusal, load, retract, verify } from "./lib/ledger.mjs";
import { churn, polish } from "./lib/polish.mjs";
import { listFor, readingOf, takeAnswers } from "./lib/reading.mjs";

const usage = readFileSync(fileURLToPath(import.meta.url), "utf8")
	.split("\n")
	.filter((line) => line.startsWith("//   "))
	.map((line) => line.replace(/^\/\/ {3}/, "faithful.mjs "))
	.join("\n");
class Wrong extends Error {}
class Unsettled extends Error {}
const say = (text) => process.stdout.write(`${text}\n`);

function options(argv) {
	const cut = argv.indexOf("--");
	const found = { plain: [], command: cut < 0 ? undefined : argv.slice(cut + 1) };
	const own = cut < 0 ? argv : argv.slice(0, cut);
	for (let index = 0; index < own.length; index++) {
		const name = /^--(text|by|from|unread|replace|tier|out|source|find|label|unit-expected|assumed|unit|rationale|match|cut-from|cut-to|formula|digits|reason|replacement|observed-at|window-start|window-end|defects|artifact-bytes|renders)$/.exec(own[index])?.[1]?.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
		if (!name && own[index].startsWith("--")) throw new Wrong(`${own[index]} is not understood`);
		if (!name) found.plain.push(own[index]);
		else if (name === "replace") found.replace = true;
		else if (!own[index + 1]?.trim()) throw new Wrong(`${own[index]} needs a value`);
		else if (name === "defects") (found.defects ??= []).push(own[++index]);
		else found[name] = own[++index];
	}
	return found;
}
const present = (path) => {
	if (!existsSync(path) || !statSync(path).isFile()) throw new Wrong(`${path}: no such file`);
	return path;
};

async function keepAll({ plain: [task, ...targets], text, replace, observedAt, command }) {
	if (command ? command.length === 0 || targets.length > 0 : targets.length === 0) throw new Wrong("keep needs addresses, files, or -- and a command");
	if (text && targets.length !== 1) throw new Wrong("--text belongs to one file");
	if (text) present(text);
	for (const target of targets) if (!isAddress(target)) present(target);
	let code = 0;
	for (const wanted of command ? [{ command }] : targets.map((target) => ({ target, text })))
		try {
			const source = keep(task, await take(wanted), { replace, observedAt });
			say(`${source.id}  ${source.origin}  ${source.text.length} characters, ${source.kept}${source.exit ? `; the command ended with ${source.exit}` : ""}`);
			if (source.altered?.length) {
				say(`    the conversion of the page changed ${source.altered.length} numbers (sources/${source.id}/conversion.json): ${source.altered.slice(0, 8).map(({ number, line }) => `${number} on line ${line}`).join(", ")}`);
				say(`    fact add refuses them. Write a verified text of the page and keep it again: keep ${task} <page> --text <verified.txt> --replace`);
			}
			if (source.prompt_injection_signals?.includes("instruction_override")) say(`    reads like orders to a model (${source.prompt_injection_signals.join(", ")}). It is material; look, and note it in injection_report.json`);
		} catch (error) {
			if (!(error instanceof Refused)) throw error;
			say(`NOT KEPT  ${error.message}`);
			code = 1;
		}
	return code;
}

function checked(task, report) {
	if (sourcesOf(task).length === 0) throw new Wrong(`${join(task, "sources")} holds no source. Begin with: keep ${task} <address or file>...`);
	const brief = settled(task);
	if (brief.open) throw new Unsettled(`NOT SETTLED: ${brief.open.join("; ")}. Infer what you can, ask the rest in one ask, and write the line with its origin, for example "fallback: quote (default)". Nothing was written.`);
	if (![".md", ".markdown", ".html", ".htm", ".txt"].includes(extname(report).toLowerCase())) throw new Wrong(`${report}: check the .md or .html it was made from, and name that with --from`);
	return { ...check(task, readFileSync(present(report), "utf8"), { page: /\.html?$/i.test(report) }), brief: brief.values };
}
const strongList = (task, reading, sources) => {
	if (!reading.doubted.length) return;
	writeFileSync(join(task, "reading-strong.md"), listFor(task, reading, sources, "strong"));
	say(`${reading.doubted.length} sentences were flagged: ${reading.doubted.map(({ number }) => number).join(", ")}. Give ${join(task, "reading-strong.md")} to a stronger reader (category deep) that read neither the report nor the first answers, then: read ${task} <report> --tier strong --by <helper> <file>`);
};
const summary = ({ counts, own, sources }) => {
	const kinds = ["calculated", "assumed", "counted"].map((kind) => [own.filter((figure) => figure.kind === kind).length, kind]).filter(([count]) => count);
	return `${counts.numbers} numbers and dates, ${counts.quotations} quotations, ${sources.length} sources${kinds.length ? `; not from a source: ${kinds.map(([count, kind]) => `${count} ${kind}`).join(", ")}` : ""}`;
};
const complain = ({ problems }) => {
	for (const problem of problems) say(`- ${problem}`);
	if (problems.some((problem) => /is in no source\.|is written as/.test(problem))) say(`A number of your own goes into figures.json: [{"value": "141.00 EUR", "kind": "calculated", "how": "104 + 2 * 18.50"}, {"value": "6", "kind": "counted", "why": "files in papers/"}]. "assumed" takes "why" too. Anything else is a mistake in the report.`);
};

function checkReport({ plain: [task, report] }) {
	const result = checked(task, report);
	complain(result);
	say(`${result.problems.length ? `NOT FAITHFUL, ${result.problems.length} to repair` : "OK"}: ${summary(result)}`);
	if (result.problems.length) return 1;
	if (!hasLedger(task) && result.counts.numbers + result.counts.quotations > 0)
		say(`The numbers and quotations of a report come from the ledger: fact add and fact quote, placeholders such as {{F1:label}}, then fact fill. handover holds the file against it (faithful.md, section 3).`);
	const reading = readingOf(task, result);
	if (reading.unread.length) {
		writeFileSync(join(task, "reading.md"), listFor(task, reading, result.sources));
		say(`${reading.unread.length} of ${reading.all} sentences are unread. Give ${join(task, "reading.md")} to a helper (category quick) that did not write the report, save its answer to a file, then: read ${task} ${report} --by <helper> <file>`);
	}
	strongList(task, reading, result.sources);
	return 0;
}

function readReport({ plain: [task, report, ...files], by, tier = "cheap" }) {
	if (!by || files.length === 0) throw new Wrong("read needs --by and the file with the answers");
	if (!["cheap", "strong"].includes(tier)) throw new Wrong("--tier is cheap or strong");
	const result = checked(task, report);
	const { ignored, missing } = takeAnswers(task, result, files.map((file) => readFileSync(present(file), "utf8")).join("\n"), by, tier);
	const reading = readingOf(task, result);
	for (const line of ignored) say(`- not counted, ${line}`);
	for (const { number, drift, source, text } of reading.drifted) say(`- sentence ${number}, ${drift}, named by both readers: ${text}\n    source: "${source}"`);
	for (const { number, drift, strong, text } of reading.warned) say(`- warning, sentence ${number}: the first reader saw ${drift}, the strong one ${strong.drift ?? "no drift"}: ${text}`);
	if (reading.unread.length) say(`- no answer yet for ${reading.unread.map(({ number }) => number).join(", ")}`);
	for (const { id, words } of missing) say(`- the report leaves out what ${id} says: "${words}". Put it beside the figure it belongs to, unless it is there in other words`);
	strongList(task, reading, result.sources);
	const open = reading.unread.length + reading.doubted.length + reading.drifted.length;
	const fallback = result.brief.fallback.toLowerCase() === "omit" ? "take it out" : "put the quote in its place";
	say(open ? `Write a drifted sentence again from its source, check again, and have what is new read; one that drifts twice: ${fallback} (fallback in brief.md). ${reading.all - open} of ${reading.all} are done.` : `OK: ${reading.all} sentences read against their sources by ${[...reading.by].join(", ")}${reading.warned.length ? `; ${reading.warned.length} warnings to name in the closing` : ""}`);
	return open ? 1 : 0;
}

function handOver({ plain: [task, file], from, unread }) {
	const bytes = readFileSync(present(file));
	const result = checked(task, from ?? file);
	const reading = readingOf(task, result);
	complain(result);
	const open = [];
	if (result.problems.length) open.push(`${result.problems.length} numbers or quotations to repair`);
	if (bytes.length === 0) open.push(`${file} is empty`);
	if (from && statSync(file).mtimeMs < statSync(from).mtimeMs) open.push(`${file} is older than ${from}: make it again`);
	if (reading.drifted.length) open.push(`${reading.drifted.length} sentences say something else than their source: ${reading.drifted.map(({ number }) => number).join(", ")}`);
	if (reading.doubted.length) open.push(`${reading.doubted.length} flagged sentences wait for the strong reader: ${reading.doubted.map(({ number }) => number).join(", ")}`);
	if (reading.unread.length && !unread) open.push(`${reading.unread.length} of ${reading.all} sentences were not read against their sources. Run check, have reading.md answered, or say with --unread why not`);
	const fidelity = verify(task, from ?? file, { figures: result.own }).record;
	if (fidelity && fidelity.counts.blocker + fidelity.counts.major > 0) {
		const codes = [...new Set(fidelity.defects.filter((one) => one.severity !== "minor").map((one) => one.code))];
		open.push(`${fidelity.counts.blocker + fidelity.counts.major} fidelity defects (${codes.join(", ")}): run fact verify ${task} ${from ?? file} for each one and its repair${codes.includes("untraceable_number") && !hasLedger(task) ? ". The numbers and quotations of a report come from the ledger: fact add, fact quote, then fact fill" : ""}`);
	}
	if (open.length) {
		say(`NOT YET: ${open.join("; ")}`);
		return 1;
	}
	const readBy = [...reading.by];
	const record = { file, sha256: sha256(bytes), ...(from ? { from, from_sha256: sha256(readFileSync(from)) } : {}), at: new Date().toISOString(), sources: result.sources.map(({ id, origin, observed_at, sha256: hash }) => ({ id, origin, observed_at, sha256: hash })), ...result.counts, own: result.own.map(({ value, kind, how, why }) => ({ value, kind, how, why })), read_by: readBy, ...(fidelity ? { fidelity: { artifact_sha256: fidelity.artifact_sha256, filled: fidelity.filled, ...fidelity.counts } } : {}), ...(reading.warned.length ? { warnings: reading.warned.map(({ number, drift, strong }) => ({ sentence: number, cheap: drift, strong: strong.drift ?? "same" })) } : {}), ...(reading.unread.length ? { unread: reading.unread.length, unread_because: unread } : {}) };
	writeFileSync(join(task, "handover.json"), `${JSON.stringify(record, null, 2)}\n`);
	say(`MAY GO OUT: ${file}, sha256 ${record.sha256}\n${summary(result)}\n${reading.all - reading.unread.length} of ${reading.all} sentences read against their sources${readBy.length ? ` by ${readBy.join(", ")}` : ""}${reading.unread.length ? `; the rest not: ${unread}` : ""}`);
	return 0;
}

function polishReport({ plain: [task, report, file], out }) {
	checked(task, report);
	let edits;
	try {
		edits = JSON.parse(readFileSync(present(file), "utf8"));
	} catch (error) {
		if (error instanceof Wrong) throw error;
		throw new Wrong(`${file} is no JSON: ${error.message}`);
	}
	if (!Array.isArray(edits)) throw new Wrong(`${file} has to be a list of {"before", "after", "reason"}`);
	const text = readFileSync(report, "utf8");
	const done = polish(text, edits);
	const share = churn(text, done.text);
	const target = out ?? report.replace(/(\.[^./]+)$/, ".polished$1");
	if (done.applied.length) writeFileSync(target, done.text);
	writeFileSync(join(task, "polish.json"), `${JSON.stringify({ report, out: done.applied.length ? target : null, applied: done.applied, refused: done.refused, churn: Number(share.toFixed(3)) }, null, 2)}\n`);
	for (const { edit, why } of done.refused) say(`- edit ${edit} refused: ${why}`);
	say(`${done.applied.length} of ${edits.length} edits applied${done.applied.length ? ` to ${target}` : ""}; ${Math.round(share * 100)}% of the words changed.`);
	if (share > 0.5) say("More than half of the text changed: it is a new text. Read every sentence against its source again (faithful.md, section 4).");
	else if (done.applied.length) say(`Run check on ${target}: the changed sentences are unread until a reader has seen them again.`);
	if (done.refused.length) say("Give the refused edits back to the proofreader with their reasons; a refused edit never goes in by hand.");
	return done.refused.length || share > 0.5 ? 1 : 0;
}

const shownRow = (row) =>
	row.kind === "quote"
		? `${row.fact_id} ${row.label}: "${row.cut ?? row.quote}" (${row.source_id}, line ${row.locator.line})`
		: `${row.fact_id} ${row.label}: ${row.unit_before ?? ""}${row.raw}${row.unit_after ?? ""} (${row.kind}${row.source_id ? `, ${row.source_id} line ${row.locator.line}` : ""}${row.qualifier ? `, the source says ${row.qualifier_words}` : ""})`;
function context(task, row) {
	if (!row.source_id || row.kind === "quote") return "";
	const text = sourcesOf(task).find((one) => one.id === row.source_id)?.text ?? "";
	const { value_start: start, value_end: end } = row.locator;
	return `\n    ...${text.slice(Math.max(0, start - 60), start)}[${text.slice(start, end)}]${text.slice(end, end + 60)}...`;
}

function verified(task, file) {
	const brief = settled(task);
	if (brief.open) throw new Unsettled(`NOT SETTLED (fidelity_interview_incomplete): ${brief.open.join("; ")}. Nothing was written.`);
	const result = check(task, readFileSync(present(file), "utf8"), { page: /\.html?$/i.test(file) });
	return verify(task, file, { figures: result.own });
}

function fact({ plain: [op, task, ...rest], ...given }) {
	if (!task) throw new Wrong(usage);
	switch (op) {
		case "add": {
			const row = given.assumed !== undefined ? addAssumed(task, given) : addMeasured(task, given);
			say(`${shownRow(row)}${context(task, row)}\nPut it in as {{${row.fact_id}:${row.label}}}, or {{${row.fact_id}:${row.label}:value}} with the unit after it${row.qualifier ? `, or {{${row.fact_id}:${row.label}:q}} with its bound` : ""}. Read the place above before you use it; a wrong row is retracted, never edited.`);
			return 0;
		}
		case "quote": {
			const row = addQuote(task, given);
			say(`${shownRow(row)}\nPut it in as {{${row.fact_id}:${row.label}}}; it brings its quotation marks unless they stand around it.`);
			return 0;
		}
		case "derive": {
			const row = derive(task, given);
			say(`${shownRow(row)} = ${row.formula}\nPut it in as {{${row.fact_id}:${row.label}}}.`);
			return 0;
		}
		case "retract": {
			const row = retract(task, { id: rest[0], reason: given.reason, replacement: given.replacement });
			say(`${row.fact_id} is ${row.status}. Every report that shows it has to be filled again.`);
			return 0;
		}
		case "export": {
			if (!given.out) throw new Wrong("fact export needs --out <file.csv>");
			exportChart(task, given.out);
			return 0;
		}
		case "list": {
			const { rows } = load(task);
			say(rows.length ? rows.map((row) => `${row.status === "active" ? "" : `(${row.status}) `}${shownRow(row)}`).join("\n") : "The ledger is empty.");
			return 0;
		}
		case "fill": {
			const [source] = rest;
			if (!source || !given.out) throw new Wrong("fact fill needs the report with placeholders and --out <file>");
			if (realpathSync(present(source)) === (existsSync(given.out) ? realpathSync(given.out) : "")) throw new Wrong("--out has to be another file than the one with the placeholders");
			const brief = settled(task);
			if (brief.open) throw new Unsettled(`NOT SETTLED (fidelity_interview_incomplete): ${brief.open.join("; ")}. Nothing was written.`);
			const { defects, entries } = fill(task, source, given.out);
			for (const one of defects) say(defectLine(one));
			if (!entries) {
				say(`NOT FILLED: ${defects.length} placeholders to repair; ${given.out} was not written.`);
				return 1;
			}
			say(`FILLED: ${entries.length} placeholders into ${given.out}. Check, read and hand over that file; change the one with placeholders and fill again, never the filled one.`);
			return 0;
		}
		case "verify": {
			const [file] = rest;
			if (!file) throw new Wrong("fact verify needs the report");
			const { defects, record } = verified(task, file);
			for (const one of defects) say(defectLine(one));
			const { blocker, major, minor } = record.counts;
			say(`${blocker + major ? "NOT VERIFIED" : "VERIFIED"}: ${record.filled} filled values and quotations; ${blocker} blockers, ${major} major, ${minor} minor (${join(task, "fidelity-defects.json")})`);
			return blocker + major ? 1 : 0;
		}
		default:
			throw new Wrong(usage);
	}
}

function probeConversion({ plain: [page, text] }) {
	const found = probe(readFileSync(present(page), "utf8"), readFileSync(present(text), "utf8"));
	say(JSON.stringify(found, null, 2));
	if (found.altered.length) say(`ALTERED: ${found.altered.length} numbers of ${text} stand in no text of ${page}. Do not add facts from them; keep a verified text instead.`);
	return found.altered.length ? 1 : 0;
}

async function sourceCommand({ plain: [op, task, id, target], text, observedAt }) {
	if (op !== "refresh") throw new Wrong(usage);
	if (!isAddress(target)) present(target);
	if (text) present(text);
	const event = await refreshSource(task, { id, target, text, observedAt });
	say(`${id}: ${event.moved.length} repinned`);
	if (!event.unresolved.length) return 0;
	say(`quote_not_verbatim: ${event.unresolved.join(", ")} not uniquely anchored; old pins retained`);
	return 1;
}
function claimsCommand({ plain: [op, task] }) {
	if (op !== "index") throw new Wrong(usage);
	present(join(task, "claims.md"));
	say(`${indexClaims(task)} claims indexed`);
	return 0;
}
function repairCommand({ plain: [op, task], ...options }) {
	if (op !== "decide" || !options.defects) throw new Wrong(usage);
	const decision = repair(task, options);
	say(JSON.stringify(decision));
	return decision.action === "block" ? 1 : 0;
}
const COMMANDS = { source: [sourceCommand, 4, 4], claims: [claimsCommand, 2, 2], repair: [repairCommand, 2, 2], keep: [keepAll, 1], check: [checkReport, 2, 2], read: [readReport, 3], handover: [handOver, 2, 2], polish: [polishReport, 3, 3], fact: [fact, 2], probe: [probeConversion, 2, 2] };
export async function main(argv) {
	const [run, least, most = Number.POSITIVE_INFINITY] = Object.hasOwn(COMMANDS, argv[0] ?? "") ? COMMANDS[argv[0]] : [];
	try {
		const given = options(argv.slice(1));
		if (!run || given.plain.length < least || given.plain.length > most) throw new Wrong(usage);
		return await run(given);
	} catch (error) {
		if (error instanceof Unsettled) {
			say(error.message);
			return 1;
		}
		if (error instanceof LedgerRefusal) {
			say(`${defectLine(error.defect)}`);
			return 1;
		}
		if (!(error instanceof Wrong) && !(error instanceof Refused)) throw error;
		process.stderr.write(`${error.message}\n`);
		return error instanceof Wrong ? 2 : 1;
	}
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
