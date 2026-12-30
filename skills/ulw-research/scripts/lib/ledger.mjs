// The fact ledger: every number and quotation a report shows comes from a row, and a row comes only from a kept source, a
// formula over other rows, or an assumption with its reason. The report is written with placeholders; fill renders them
// all or writes nothing, and verify holds the delivered file against the rows, the sources and the brief.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { blocks, defect } from "./codes.mjs";
import { numerals } from "./conversion.mjs";
import { calculate, datesIn, numbersIn, sameValue, unitSpan } from "./figures.mjs";
import { refresh, windowFault } from "./capture.mjs";
import { bindings, chartCsv, plotRows } from "./bindings.mjs";
import { sourcesOf } from "./keep.mjs";
import { flat, sentencesOf } from "./report.mjs";

const NEAR = 80;
const LABEL = /^[a-z0-9_-]{1,32}$/;
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;
const FORM = /^([FQ]\d+):([a-z0-9_-]{1,32})(?::(value|q))?$/;
const QUALIFIERS = [
	["upper_inclusive", "up to", /\b(?:up to|at most|no more than|a maximum of|maximum)\s*$|최대\s*$/i, /^\s*이하/],
	["lower_inclusive", "at least", /\b(?:at least|no fewer than|no less than|a minimum of|minimum)\s*$|최소\s*$/i, /^\s*이상/],
	["approximate", "about", /\b(?:about|around|approximately|roughly|some|circa|ca\.)\s*$|약\s*$/i, /^\s*(?:가량|정도|안팎)/],
	["near", "nearly", /\b(?:nearly|almost|close to)\s*$|거의\s*$/i, /^\s*(?:가까이|육박)/],
	["lower_exclusive", "more than", /\b(?:over|more than|above)\s*$/i, /^\s*초과/],
	["upper_exclusive", "less than", /\b(?:under|less than|below|fewer than)\s*$/i, /^\s*미만/],
];
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
/** A refusal of a ledger command: nothing was written. */
export class LedgerRefusal extends Error {
	constructor(code, message) {
		super(message);
		this.defect = defect(code, message);
	}
}
const refuse = (code, message) => {
	throw new LedgerRefusal(code, message);
};

const path = (task) => join(task, "fact-ledger.json");
const fillsPath = (task) => join(task, "fills.json");
export const hasLedger = (task) => existsSync(path(task));
export function load(task) {
	return existsSync(path(task)) ? JSON.parse(readFileSync(path(task), "utf8")) : { schemaVersion: 1, rows: [], events: [] };
}
function save(task, ledger, event) {
	ledger.events.push({ at: new Date().toISOString(), ...event });
	writeFileSync(path(task), `${JSON.stringify(ledger, null, 2)}\n`);
}
const nextId = (ledger, letter) => `${letter}${1 + Math.max(0, ...ledger.rows.filter((row) => row.fact_id.startsWith(letter)).map((row) => Number(row.fact_id.slice(1))))}`;
const label = (given) => (LABEL.test(given ?? "") ? given : refuse("unresolved_placeholder", `--label "${given ?? ""}" has to be 1 to 32 of a-z, 0-9, _ and -`));

/** The `## Faithful to` block as its text, so that a fill knows which brief it was made under. */
export function briefHash(task) {
	const file = join(task, "brief.md");
	const block = existsSync(file) ? /^## Faithful to[ \t]*\r?\n([^]*?)(?=^## |(?![^]))/m.exec(readFileSync(file, "utf8"))?.[1] : undefined;
	return block === undefined ? undefined : sha256(block.trim());
}
const ownAllowed = (brief) => !/^\s*(?:no|none|not allowed|forbidden|nein|아니|금지|불가)/i.test(brief?.["own calculations"] ?? "");

function sourceOf(task, id) {
	const source = sourcesOf(task).find((one) => one.id === id);
	if (!source) refuse("fact_not_located", `${id ?? "--source"}: no such kept source`);
	if (source.changed) refuse("snapshot_hash_mismatch", `${id} (${source.origin}) is no longer what was kept`);
	return source;
}
const alteredOf = (task, id) => {
	const file = join(task, "sources", id, "conversion.json");
	return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).altered ?? []) : [];
};

/** Sentences of a source with where they stand: a line is never joined to the next one. */
function sentencesIn(text) {
	const found = [];
	let offset = 0;
	text.split("\n").forEach((line, index) => {
		let from = 0;
		for (const end of [...line.matchAll(/[.!?\u3002](?=\s+\S|$)/g)].map((match) => match.index + 1).concat(line.length)) {
			if (end <= from) continue;
			const part = line.slice(from, end);
			const lead = part.length - part.trimStart().length;
			if (part.trim()) found.push({ text: part.trim(), start: offset + from + lead, end: offset + end, line: index + 1 });
			from = end;
		}
		offset += line.length + 1;
	});
	return found;
}
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const anchorPattern = (words) => new RegExp(words.trim().split(/\s+/).map(escape).join("\\s+"), "giu");

function refuseAltered(task, source, sentence) {
	const inside = numerals(sentence.text).map(({ text }) => text);
	const hit = alteredOf(task, source.id).find((altered) => altered.line === sentence.line && inside.includes(altered.number));
	if (hit) refuse("conversion_altered_number", `${source.id}, line ${hit.line}: ${hit.number} was changed when the page became text ("${hit.context}")`);
}

/** A measured row: the first number after the anchor, in the same sentence, at most 80 characters on. */
export function addMeasured(task, { source: id, find, label: name, unitExpected }) {
	const fact = label(name);
	if (!find?.trim()) refuse("fact_not_located", "--find needs the words that stand before the number");
	const source = sourceOf(task, id);
	const hits = [...source.text.matchAll(anchorPattern(find))];
	if (hits.length === 0) refuse("fact_not_located", `"${find}" is not in ${source.id}`);
	if (hits.length > 1) refuse("fact_ambiguous", `"${find}" stands ${hits.length} times in ${source.id}`);
	const [hit] = hits;
	const sentence = sentencesIn(source.text).find((one) => hit.index >= one.start && hit.index < one.end);
	const after = hit.index + hit[0].length;
	const window = source.text.slice(after, Math.min(sentence.end, after + NEAR + 40));
	const number = numbersIn(datesIn(window).rest).find((one) => one.at <= NEAR);
	if (!number) refuse("fact_not_located", `no number within ${NEAR} characters after "${find}" in that sentence of ${source.id}`);
	refuseAltered(task, source, sentence);
	const start = after + number.at;
	const end = start + number.text.length;
	const unit = unitSpan(source.text, start, end);
	if (unitExpected && unitExpected !== (number.unit ?? "none")) refuse("unit_mismatch", `the number is ${number.text} in ${number.unit ?? "no unit"}, not ${unitExpected}`);
	const before = source.text.slice(Math.max(sentence.start, start - unit.before.length - 30), start - unit.before.length);
	const behind = source.text.slice(end + unit.after.length, end + unit.after.length + 4);
	const bound = QUALIFIERS.find(([, , ahead, after]) => ahead.test(before) || after.test(behind));
	const ledger = load(task);
	const row = {
		fact_id: nextId(ledger, "F"),
		kind: "measured",
		label: fact,
		value: number.readings[0].value,
		raw: number.text,
		unit: number.unit ?? null,
		unit_before: unit.before,
		unit_after: unit.after,
		...(bound ? { qualifier: bound[0], qualifier_words: bound[1] } : {}),
		quote: sentence.text,
		source_id: source.id,
		snapshot_sha256: source.sha256,
		text_sha256: source.text_sha256,
		locator: { artifact: "text.txt", line: sentence.line, start: sentence.start, end: sentence.end, value_start: start, value_end: end },
		observed_at: source.observed_at,
		status: "active",
	};
	ledger.rows.push(row);
	save(task, ledger, { op: "add", id: row.fact_id });
	return row;
}

export function addAssumed(task, { assumed, unit, rationale, label: name }) {
	const fact = label(name);
	const [number] = numbersIn(String(assumed));
	if (!number) refuse("unresolved_placeholder", `--assumed "${assumed}" is no number`);
	if (!rationale?.trim()) refuse("unresolved_placeholder", "an assumed value needs --rationale: why this value");
	if (!ownAllowed(briefValues(task))) refuse("derived_not_allowed", "the brief allows no numbers of your own");
	const ledger = load(task);
	const row = { fact_id: nextId(ledger, "F"), kind: "assumed", label: fact, value: number.readings[0].value, raw: number.text, unit: unit && unit !== "null" ? unit : null, unit_before: "", unit_after: unit && unit !== "null" ? ` ${unit}` : "", rationale: rationale.trim(), status: "active" };
	ledger.rows.push(row);
	save(task, ledger, { op: "assume", id: row.fact_id });
	return row;
}

/** A quotation: the one sentence of the source that holds the words, whole, so that a cut can never drop its hedge unseen. */
export function addQuote(task, { source: id, match, label: name, cutFrom, cutTo }) {
	const fact = label(name);
	if (!match?.trim()) refuse("fact_not_located", "--match needs words of the sentence");
	const source = sourceOf(task, id);
	const wanted = flat(match);
	const found = sentencesIn(source.text).filter((sentence) => flat(sentence.text).includes(wanted));
	if (found.length === 0) refuse("fact_not_located", `no sentence of ${source.id} holds "${match}"`);
	if (found.length > 1) refuse("fact_ambiguous", `${found.length} sentences of ${source.id} hold "${match}" (lines ${found.map((one) => one.line).join(", ")})`);
	const [sentence] = found;
	refuseAltered(task, source, sentence);
	let cut;
	if (cutFrom !== undefined || cutTo !== undefined) {
		const once = (words) => words !== undefined && sentence.text.split(words).length === 2;
		const from = cutFrom ?? sentence.text.slice(0, 1);
		const to = cutTo ?? sentence.text.slice(-1);
		if (!once(from) || !once(to) || sentence.text.indexOf(from) > sentence.text.indexOf(to)) refuse("quote_anchor_unresolved", `--cut-from and --cut-to have to stand once each, in that order, in: ${sentence.text}`);
		cut = sentence.text.slice(sentence.text.indexOf(from), sentence.text.indexOf(to) + to.length);
	}
	const ledger = load(task);
	const row = { fact_id: nextId(ledger, "Q"), kind: "quote", label: fact, quote: sentence.text, ...(cut ? { cut } : {}), source_id: source.id, snapshot_sha256: source.sha256, text_sha256: source.text_sha256, locator: { artifact: "text.txt", line: sentence.line, start: sentence.start, end: sentence.end }, observed_at: source.observed_at, status: "active" };
	ledger.rows.push(row);
	save(task, ledger, { op: "quote", id: row.fact_id });
	return row;
}

const decimals = (raw) => /[.,](\d+)$/.exec(String(raw).replace(/,(?=\d{3}(?!\d))/g, ""))?.[1].length ?? 0;
/** A row calculated exactly from other rows: `--formula "F3 - F4"`. */
export function derive(task, { formula, unit, label: name, digits, rationale, windowStart, windowEnd }) {
	const fact = label(name);
	if (!formula?.trim()) refuse("unresolved_placeholder", "--formula needs ids of rows, numbers, + - * / and brackets");
	if (unit === undefined) refuse("unresolved_placeholder", "a derived row names its unit with --unit, --unit null for none");
	if (!ownAllowed(briefValues(task))) refuse("derived_not_allowed", "the brief allows no numbers of your own");
	const ledger = load(task);
	const ids = [...formula.matchAll(/\bF\d+\b/g)].map((match) => match[0]);
	const rows = ids.map((id) => ledger.rows.find((row) => row.fact_id === id && row.status === "active") ?? refuse("unresolved_placeholder", `${id} is no active row`));
	const window = windowStart || windowEnd ? { start: windowStart, end: windowEnd } : undefined;
	const fault = windowFault(window, rows, ledger);
	if (fault) refuse(fault.code, fault.message);
	const tokens = formula.match(/F\d+|\d+(?:\.\d+)?|[-+*/()]|\S/g) ?? [];
	for (let at = 1; at < tokens.length - 1; at++) {
		if (tokens[at] !== "+" && tokens[at] !== "-") continue;
		const [left, right] = [ledger.rows.find((row) => row.fact_id === tokens[at - 1]), ledger.rows.find((row) => row.fact_id === tokens[at + 1])];
		if (left && right && left.unit !== right.unit) refuse("incompatible_operands", `${left.fact_id} ${tokens[at]} ${right.fact_id} puts ${left.unit ?? "no unit"} and ${right.unit ?? "no unit"} together`);
		if (left?.unit === "%" && right?.unit === "%" && tokens[at] === "-" && unit === "%") refuse("incompatible_operands", `${left.fact_id} - ${right.fact_id} is a difference of two percentages: --unit pp`);
	}
	let result;
	try {
		result = calculate(formula.replace(/\bF\d+\b/g, (id) => String(ledger.rows.find((row) => row.fact_id === id).value)));
	} catch (error) {
		refuse("unresolved_placeholder", `--formula: ${error.message}`);
	}
	const places = digits === undefined ? Math.max(0, ...rows.map((row) => decimals(row.raw))) : Number(digits);
	if (!Number.isInteger(places) || places < 0 || places > 10) refuse("unresolved_placeholder", "--digits takes 0 to 10");
	const shown = result.value.toFixed(places);
	const named = unit === "null" ? null : unit;
	const like = rows.find((row) => row.unit === named && row.unit_after);
	const row = {
		fact_id: nextId(ledger, "F"),
		kind: "derived",
		label: fact,
		value: Number(shown),
		exact: `${result.exact.n}/${result.exact.d}`,
		raw: shown,
		unit: named,
		unit_before: like?.unit_before ?? "",
		unit_after: named === null ? "" : (like?.unit_after ?? ` ${named}`),
		formula,
		derived_from: [...new Set(ids)],
		snapshot_window: window,
		...(rationale ? { rationale } : {}),
		status: "active",
	};
	ledger.rows.push(row);
	save(task, ledger, { op: "derive", id: row.fact_id });
	return row;
}

export function retract(task, { id, reason, replacement }) {
	const ledger = load(task);
	const row = ledger.rows.find((one) => one.fact_id === id);
	if (!row || row.status !== "active") refuse("unresolved_placeholder", `${id} is no active row`);
	if (!reason?.trim()) refuse("unresolved_placeholder", "retract needs --reason");
	if (replacement !== undefined && !ledger.rows.some((one) => one.fact_id === replacement && one.status === "active")) refuse("unresolved_placeholder", `${replacement} is no active row`);
	row.status = replacement === undefined ? "retracted" : "superseded";
	save(task, ledger, { op: row.status, id, reason: reason.trim(), ...(replacement ? { replacement } : {}) });
	return row;
}

function briefValues(task) {
	const file = join(task, "brief.md");
	if (!existsSync(file)) return undefined;
	const values = {};
	const block = /^## Faithful to[ \t]*\r?\n([^]*?)(?=^## |(?![^]))/m.exec(readFileSync(file, "utf8"))?.[1] ?? "";
	for (const [, field, value] of block.matchAll(/^\s*(?:[-*]\s+)?([a-z ]+?):\s*(.*?)\s*(?:\([a-z]+\))?\s*$/gim)) values[field.toLowerCase()] = value;
	return values;
}

/** Why a row cannot stand in a report now, or nothing. */
function unfit(task, ledger, row, sources, seen = new Set()) {
	if (row.status !== "active") return defect("unresolved_placeholder", `${row.fact_id} was ${row.status}`);
	if (row.source_id) {
		const source = sources.find((one) => one.id === row.source_id);
		if (!source || source.changed || source.observed_at !== row.observed_at || source.sha256 !== row.snapshot_sha256 || source.text_sha256 !== row.text_sha256) return defect("snapshot_hash_mismatch", `${row.fact_id} rests on ${row.source_id}, which is no longer the copy it was read from`);
		if (row.kind === "quote" && !flat(source.text).includes(flat(row.quote))) return defect("quote_not_verbatim", `${row.fact_id} is no longer in ${row.source_id}`);
	}
	if ((row.kind === "derived" || row.kind === "assumed") && !ownAllowed(briefValues(task))) return defect("derived_not_allowed", `${row.fact_id} is ${row.kind}, and the brief allows no numbers of your own`);
	const fault = windowFault(row.snapshot_window, [row], ledger);
	if (fault) return fault;
	for (const id of row.derived_from ?? []) {
		const operand = ledger.rows.find((one) => one.fact_id === id);
		if (seen.has(id)) continue;
		seen.add(id);
		const wrong = operand ? unfit(task, ledger, operand, sources, seen) : defect("unresolved_placeholder", `${row.fact_id} is calculated from ${id}, which is not in the ledger`);
		if (wrong) return defect(wrong.code, `${row.fact_id} is calculated from ${id}: ${wrong.message}`);
	}
	return undefined;
}

export async function refreshSource(task, options) {
	const ledger = load(task);
	const event = await refresh(task, ledger, { ...options, sentences: sentencesIn });
	save(task, ledger, event);
	return event;
}

export function exportChart(task, file) {
	const ledger = load(task);
	const sources = sourcesOf(task);
	const rows = plotRows(ledger);
	for (const row of rows) {
		const fault = unfit(task, ledger, row, sources);
		if (fault) refuse(fault.code, fault.message);
	}
	writeFileSync(file, chartCsv(rows));
}

const QUOTE_MARKS = /["\u201c\u201d\u201e\u00ab\u00bb\u300c\u300d\u300e\u300f]/;
function render(row, mode, around) {
	if (row.kind === "quote") {
		const words = row.cut ?? row.quote;
		return QUOTE_MARKS.test(around.before) && QUOTE_MARKS.test(around.after) ? words : `"${words}"`;
	}
	const whole = `${row.unit_before ?? ""}${row.raw}${row.unit_after ?? ""}`;
	if (mode === "value") return row.raw;
	if (mode === "q") return row.qualifier_words ? `${row.qualifier_words} ${whole}` : whole;
	return whole;
}

/** Renders every placeholder of `source` into `out`, or nothing at all: `{ defects }`, and the file only when there are none. */
export function fill(task, sourceFile, outFile) {
	const text = readFileSync(sourceFile, "utf8");
	const ledger = load(task);
	const sources = sourcesOf(task);
	const brief = briefHash(task);
	const defects = [];
	const entries = [];
	let out = "";
	let from = 0;
	for (const match of text.matchAll(PLACEHOLDER)) {
		const inner = match[1];
		if (!/^[FQ]\d/.test(inner)) continue;
		out += text.slice(from, match.index);
		from = match.index + match[0].length;
		const form = FORM.exec(inner);
		const row = form && ledger.rows.find((one) => one.fact_id === form[1]);
		const fault = !form
			? defect("unresolved_placeholder", `{{${inner}}} is no placeholder: {{F<n>:label}}, {{F<n>:label:value}}, {{F<n>:label:q}} or {{Q<n>:label}}`)
			: !row
				? defect("unresolved_placeholder", `{{${inner}}}: the ledger has no ${form[1]}`)
				: row.label !== form[2]
					? defect("pointer_label_mismatch", `{{${inner}}}: ${row.fact_id} is labelled ${row.label}`)
					: row.kind === "quote" && form[3]
						? defect("unresolved_placeholder", `{{${inner}}}: a quotation has no :${form[3]}`)
						: unfit(task, ledger, row, sources);
		if (fault) {
			defects.push(fault);
			out += match[0];
			continue;
		}
		const shown = render(row, form[3], { before: text.slice(Math.max(0, match.index - 1), match.index), after: text.slice(from, from + 1) });
		if (row.kind !== "quote" && form[3] !== "value" && row.unit_after?.trim() && text.slice(from).replace(/^[\s\u00a0]+/, "").startsWith(row.unit_after.trim()))
			defects.push(defect("unit_duplicated", `{{${inner}}} is followed by its own unit "${row.unit_after.trim()}" again`));
		entries.push({ id: row.fact_id, label: row.label, mode: form[3] ?? "whole", text: shown, start: out.length, end: out.length + shown.length });
		out += shown;
	}
	out += text.slice(from);
	if (brief === undefined) defects.push(defect("fidelity_interview_incomplete", "brief.md has no \"## Faithful to\" block"));
	if (defects.some((one) => blocks(one.code))) return { defects };
	writeFileSync(outFile, out);
	const fills = existsSync(fillsPath(task)) ? JSON.parse(readFileSync(fillsPath(task), "utf8")) : {};
	fills[resolve(outFile)] = { source: sourceFile, out: outFile, sha256: sha256(out), brief_sha256: brief, entries };
	writeFileSync(fillsPath(task), `${JSON.stringify(fills, null, 2)}\n`);
	return { defects, entries };
}

const blank = (text, spans) => spans.reduce((rest, [start, end]) => rest.slice(0, start) + rest.slice(start, end).replace(/[^\n]/g, " ") + rest.slice(end), text);
const isYear = (number) => !number.unit && number.readings.some(({ value }) => Number.isInteger(value) && value >= 1900 && value <= 2100) && /^\d{4}$/.test(number.text);

/** Holds a delivered file against the ledger. Writes `fidelity-defects.json` and answers `{ defects, record }`. */
export function verify(task, file, { page = /\.html?$/i.test(file), figures = [] } = {}) {
	const text = readFileSync(file, "utf8");
	const ledger = load(task);
	const sources = sourcesOf(task);
	const fills = existsSync(fillsPath(task)) ? JSON.parse(readFileSync(fillsPath(task), "utf8")) : {};
	const map = fills[resolve(file)];
	const defects = [];
	const spans = [];
	const brief = briefHash(task);
	if (brief === undefined) defects.push(defect("fidelity_interview_incomplete", "brief.md has no \"## Faithful to\" block"));
	else if (map && map.brief_sha256 !== brief) defects.push(defect("brief_changed", `${file} was filled under another "## Faithful to" block`));
	const inspect = (id) => {
		const row = ledger.rows.find((one) => one.fact_id === id);
		const fault = row ? unfit(task, ledger, row, sources) : defect("unresolved_placeholder", `Unknown fact ${id}`);
		if (fault) defects.push(fault);
	};
	defects.push(...bindings(task, { file, text, ledger, inspect }));
	let cursor = 0;
	for (const entry of map?.entries ?? []) {
		const row = ledger.rows.find((one) => one.fact_id === entry.id);
		// An untouched file has every value where fill put it; after an edit each one is looked for in its order.
		const at = map.sha256 === sha256(text) ? entry.start : text.indexOf(entry.text, cursor);
		if (at < 0) {
			defects.push(defect(row?.kind === "quote" ? "quote_not_verbatim" : "value_mismatch", `${entry.id} (${entry.label}) was filled as ${JSON.stringify(entry.text)}, and that no longer stands there`));
			continue;
		}
		cursor = at + entry.text.length;
		spans.push([at, cursor]);
		const wrong = row ? (row.label === entry.label ? unfit(task, ledger, row, sources) : defect("pointer_label_mismatch", `${entry.id} is now labelled ${row.label}`)) : defect("unresolved_placeholder", `${entry.id} is gone from the ledger`);
		if (wrong) defects.push(wrong);
		if (!wrong && row?.relocated) defects.push(defect("relocated", `${entry.id}: byte ${row.relocated}`));
		if (!row || row.kind === "quote") continue;
		if (render(row, entry.mode, { before: "", after: "" }) !== entry.text) defects.push(defect("value_mismatch", `${entry.id} now renders as ${render(row, entry.mode, { before: "", after: "" })}, the file shows ${entry.text}`));
		if (entry.mode === "value" && row.unit) {
			const plain = text.slice(0, cursor) + text.slice(cursor, cursor + 60).replace(/<[^>]*>|[*_`]/g, "");
			const found = unitSpan(plain, at, cursor).unit;
			if (found && found !== row.unit) defects.push(defect("unit_mismatch", `${entry.id} is in ${row.unit}; the file writes ${found} after it`));
			else if (!found) defects.push(defect("unit_unbound", `${entry.id} (${row.unit}) shows no unit after its value`));
		}
		const [, , ahead, after] = QUALIFIERS.find(([kind]) => kind === row.qualifier) ?? [];
		if (ahead && entry.mode !== "q" && !ahead.test(text.slice(Math.max(0, at - 30), at).replace(/[*_`]|<[^>]*>/g, "")) && !after.test(text.slice(cursor, cursor + 6)))
			defects.push(defect("qualifier_dropped", `${entry.id}: the source says "${row.qualifier_words}" ${row.raw}; the file drops the bound`));
	}
	for (const match of text.matchAll(PLACEHOLDER)) if (/^[FQ]\d/.test(match[1])) defects.push(defect("unresolved_placeholder", `{{${match[1]}}} was never filled`));
	const rest = blank(text, spans);
	for (const sentence of sentencesOf(rest, { page, known: sources })) {
		for (const quote of sentence.quotes) defects.push(defect("quote_unbound", `"${quote.slice(0, 80)}" is a quotation no ledger row backs`, { sentence: sentence.text.slice(0, 120) }));
		const numbers = numbersIn(datesIn(sentence.figures).rest);
		for (const number of numbers) {
			if (isYear(number) || figures.some((figure) => figure.number && sameValue(number, figure.number))) continue;
			defects.push(defect("untraceable_number", `${number.text} is typed, not filled from a row`, { sentence: sentence.text.slice(0, 120) }));
		}
	}
	const counts = { blocker: 0, major: 0, minor: 0 };
	for (const one of defects) counts[one.severity]++;
	const record = { record_kind: "fidelity", report: file, artifact_sha256: sha256(text), brief_sha256: brief ?? null, written_at: new Date().toISOString(), filled: spans.length, counts, defects };
	writeFileSync(join(task, "fidelity-defects.json"), `${JSON.stringify(record, null, 2)}\n`);
	return { defects, record };
}
