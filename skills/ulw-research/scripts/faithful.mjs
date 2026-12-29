#!/usr/bin/env node
// Holds a report against copies of its sources.
//   keep <task folder> <address or file>... [--text <file with its text>] [--replace]     copies become S1, S2, ...
//   keep <task folder> [--replace] -- <command> [arguments]                                the output of a command is a source
//   check <task folder> <report.md or .html>                                              numbers, dates and quotations
//   read <task folder> <report> --by <who read it> <file with the answers>...             what a reader found in reading.md
//   handover <task folder> <file> [--from <checked report>] [--unread "<why>"]            whether this file may go out
// Exit code 0: in order. 1: something has to be repaired first. 2: called wrongly.
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "./lib/check.mjs";
import { isAddress, keep, Refused, sha256, sourcesOf, take } from "./lib/keep.mjs";
import { listFor, readingOf, takeAnswers } from "./lib/reading.mjs";

const usage = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(2, 7).map((line) => line.replace(/^\/\/ {3}/, "faithful.mjs ")).join("\n");
class Wrong extends Error {}
const say = (text) => process.stdout.write(`${text}\n`);

function options(argv) {
	const cut = argv.indexOf("--");
	const found = { plain: [], command: cut < 0 ? undefined : argv.slice(cut + 1) };
	const own = cut < 0 ? argv : argv.slice(0, cut);
	for (let index = 0; index < own.length; index++) {
		const name = /^--(text|by|from|unread|replace)$/.exec(own[index])?.[1];
		if (!name && own[index].startsWith("--")) throw new Wrong(`${own[index]} is not understood`);
		if (!name) found.plain.push(own[index]);
		else if (name === "replace") found.replace = true;
		else if (!own[index + 1]?.trim()) throw new Wrong(`--${name} needs a value`);
		else found[name] = own[++index];
	}
	return found;
}
const present = (path) => {
	if (!existsSync(path) || !statSync(path).isFile()) throw new Wrong(`${path}: no such file`);
	return path;
};

async function keepAll({ plain: [task, ...targets], text, replace, command }) {
	if (command ? command.length === 0 || targets.length > 0 : targets.length === 0) throw new Wrong("keep needs addresses, files, or -- and a command");
	if (text && targets.length !== 1) throw new Wrong("--text belongs to one file");
	if (text) present(text);
	for (const target of targets) if (!isAddress(target)) present(target);
	let code = 0;
	for (const wanted of command ? [{ command }] : targets.map((target) => ({ target, text })))
		try {
			const source = keep(task, await take(wanted), { replace });
			say(`${source.id}  ${source.origin}  ${source.text.length} characters, ${source.kept}${source.exit ? `; the command ended with ${source.exit}` : ""}`);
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
	if (![".md", ".markdown", ".html", ".htm", ".txt"].includes(extname(report).toLowerCase())) throw new Wrong(`${report}: check the .md or .html it was made from, and name that with --from`);
	return check(task, readFileSync(present(report), "utf8"), { page: /\.html?$/i.test(report) });
}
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
	const reading = readingOf(task, result);
	if (reading.unread.length) {
		writeFileSync(join(task, "reading.md"), listFor(task, reading, result.sources));
		say(`${reading.unread.length} of ${reading.all} sentences are unread. Give ${join(task, "reading.md")} to a helper that did not write the report, save its answer to a file, then: read ${task} ${report} --by <helper> <file>`);
	}
	return 0;
}

function readReport({ plain: [task, report, ...files], by }) {
	if (!by || files.length === 0) throw new Wrong("read needs --by and the file with the answers");
	const result = checked(task, report);
	const { ignored, missing } = takeAnswers(task, result, files.map((file) => readFileSync(present(file), "utf8")).join("\n"), by);
	const reading = readingOf(task, result);
	for (const line of ignored) say(`- not counted, ${line}`);
	for (const { number, drift, source, text } of reading.drifted) say(`- sentence ${number}, ${drift}: ${text}\n    source: "${source}"`);
	if (reading.unread.length) say(`- no answer yet for ${reading.unread.map(({ number }) => number).join(", ")}`);
	for (const { id, words } of missing) say(`- the report leaves out what ${id} says: "${words}". Put it beside the figure it belongs to, unless it is there in other words`);
	const open = reading.unread.length + reading.drifted.length;
	say(open ? `Write a drifted sentence again from its source, check again, and have what is new read. ${reading.all - open} of ${reading.all} are done.` : `OK: ${reading.all} sentences read against their sources by ${[...reading.by].join(", ")}`);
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
	if (reading.unread.length && !unread) open.push(`${reading.unread.length} of ${reading.all} sentences were not read against their sources. Run check, have reading.md answered, or say with --unread why not`);
	if (open.length) {
		say(`NOT YET: ${open.join("; ")}`);
		return 1;
	}
	const readBy = [...reading.by];
	const record = { file, sha256: sha256(bytes), ...(from ? { from, from_sha256: sha256(readFileSync(from)) } : {}), at: new Date().toISOString(), sources: result.sources.map(({ id, origin, observed_at, sha256: hash }) => ({ id, origin, observed_at, sha256: hash })), ...result.counts, own: result.own.map(({ value, kind, how, why }) => ({ value, kind, how, why })), read_by: readBy, ...(reading.unread.length ? { unread: reading.unread.length, unread_because: unread } : {}) };
	writeFileSync(join(task, "handover.json"), `${JSON.stringify(record, null, 2)}\n`);
	say(`MAY GO OUT: ${file}, sha256 ${record.sha256}\n${summary(result)}\n${reading.all - reading.unread.length} of ${reading.all} sentences read against their sources${readBy.length ? ` by ${readBy.join(", ")}` : ""}${reading.unread.length ? `; the rest not: ${unread}` : ""}`);
	return 0;
}

const COMMANDS = { keep: [keepAll, 1], check: [checkReport, 2, 2], read: [readReport, 3], handover: [handOver, 2, 2] };
export async function main(argv) {
	const [run, least, most = Number.POSITIVE_INFINITY] = Object.hasOwn(COMMANDS, argv[0] ?? "") ? COMMANDS[argv[0]] : [];
	try {
		const given = options(argv.slice(1));
		if (!run || given.plain.length < least || given.plain.length > most) throw new Wrong(usage);
		return await run(given);
	} catch (error) {
		if (!(error instanceof Wrong) && !(error instanceof Refused)) throw error;
		process.stderr.write(`${error.message}\n`);
		return error instanceof Wrong ? 2 : 1;
	}
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
