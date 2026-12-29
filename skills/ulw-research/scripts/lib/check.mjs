// Every number, date and quotation of a report against the kept sources. A number that no source states has to be declared
// in figures.json: calculated with its formula, assumed or counted with a reason.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { numerals } from "./conversion.mjs";
import { calculate, datesIn, literalsIn, numbersIn, roundsTo, sameDate, sameValue, significant } from "./figures.mjs";
import { sourcesOf } from "./keep.mjs";
import { flat, sentencesOf } from "./report.mjs";

const KINDS = ["calculated", "assumed", "counted"];
// Between units of time, percent and thousands. Any other number of a formula comes from somewhere.
const CONSTANTS = new Set([0, 1, 7, 10, 12, 24, 52, 60, 100, 365, 366, 1000, 3600, 1e6, 1e9]);
// Two parts of a quotation with "..." between them stand this close in the source, or they are two quotations.
const LEFT_OUT = 600;
const clip = (text, length = 110) => (text.length > length ? `${text.slice(0, length)}...` : text);

function read(text) {
	const { dates, rest } = datesIn(text);
	const numbers = numbersIn(rest);
	return { dates, numbers: [...numbers, ...numbers.flatMap((number) => number.parts ?? [])], literals: literalsIn(rest) };
}

function hasQuote(plain, quote) {
	const parts = quote.replace(/\[[^\]]*\]/g, "...").split(/\.\.\.|\u2026/).map((part) => flat(part).replace(/^[\s.,;:!?"']+|[\s.,;:!?"']+$/g, "")).filter(Boolean);
	if (parts.join("").length < 6) return false;
	for (let start = plain.indexOf(parts[0]); start >= 0; start = plain.indexOf(parts[0], start + 1)) {
		let end = start + parts[0].length;
		const rest = parts.slice(1).every((part) => {
			const next = plain.indexOf(part, end);
			if (next < 0 || next - end > LEFT_OUT) return false;
			end = next + part.length;
			return true;
		});
		if (rest) return true;
	}
	return false;
}

function declared(task, numbers) {
	const path = join(task, "figures.json");
	if (!existsSync(path)) return { figures: [], problems: [] };
	let list;
	try {
		list = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		return { figures: [], problems: [`figures.json is no JSON: ${error.message}`] };
	}
	if (!Array.isArray(list)) return { figures: [], problems: ["figures.json has to be a list"] };
	const problems = [];
	const figures = list.flatMap((entry) => {
		const { value, kind, how, why } = entry ?? {};
		const name = `figures.json, ${JSON.stringify(value)}`;
		const found = read(String(value ?? ""));
		const [date, number] = [found.dates[0], found.numbers[0]];
		if (!KINDS.includes(kind) || (!date && !number)) problems.push(`${name}: needs a "value" with a number or date and a "kind": ${KINDS.join(", ")}`);
		else if ((kind !== "calculated" || date) && !String(why ?? "").trim()) problems.push(`${name}: say "why"`);
		else if (kind === "calculated" && !date && !String(how ?? "").trim()) problems.push(`${name}: give the formula as "how", for example "(131 - 119) / 131 * 100"`);
		else return [{ value, kind, how, why, date, number, name }];
		return [];
	});
	for (const { number, how, kind, name, date } of figures) {
		if (kind !== "calculated" || date) continue;
		try {
			const result = calculate(how);
			if (!roundsTo(number, result.value)) problems.push(`${name}: ${how} is ${Number(result.value.toPrecision(6))}`);
			// 0.114 in a formula is the 11.4% of a source.
			const asShare = (used, known) => known.unit === "%" && sameValue({ readings: [{ value: used.readings[0].value * 100 }] }, known);
			const strange = result.used.filter((used) => !CONSTANTS.has(used.readings[0].value) && !numbers.some((known) => sameValue(used, known) || asShare(used, known)) && !figures.some((other) => other.number && other.number !== number && sameValue(used, other.number)));
			if (strange.length) problems.push(`${name}: ${strange.map((used) => used.text).join(", ")} in the formula is in no source and is not declared itself`);
			problems.push(...operands(name, number, result, numbers, figures));
		} catch (error) {
			problems.push(`${name}: ${error.message}`);
		}
	}
	return { figures, problems };
}

/** What the parts of a formula say about the way it was put together: units that do not go together, a difference of two
 * percentages that is no percentage, and a product more exact than its factors. */
function operands(name, number, result, numbers, figures) {
	const unitOf = (atom) => numbers.find((known) => known.unit && sameValue(atom, known))?.unit ?? figures.find((other) => other.number?.unit && sameValue(atom, other.number))?.number.unit;
	const exact = (atom) => CONSTANTS.has(atom.readings[0].value) || figures.some((other) => other.kind === "counted" && other.number && sameValue(atom, other.number));
	const problems = [];
	for (const { sign, left, right } of result.pairs) {
		const [a, b] = [unitOf(left), unitOf(right)];
		if (a && b && a !== b) problems.push(`${name}: incompatible operands: ${left.text} ${sign} ${right.text} puts ${a} and ${b} together`);
	}
	const [only] = result.pairs;
	if (result.pairs.length === 1 && result.signs.length === 1 && only.sign === "-" && unitOf(only.left) === "%" && unitOf(only.right) === "%" && number.unit === "%")
		problems.push(`${name}: a difference of two percentages is in points: write ${Number(result.value.toPrecision(6))} pp (or %p), not %`);
	const loose = result.used.filter((atom) => !exact(atom));
	if (result.signs.length && result.signs.every((sign) => sign === "*" || sign === "/") && loose.length) {
		const fewest = Math.min(...loose.map((atom) => significant(atom.text)));
		const said = significant(/\d[\d.,]*/.exec(number.text)?.[0] ?? "0");
		if (said > fewest) problems.push(`${name}: ${number.text} has ${said} significant figures; ${loose.map((atom) => atom.text).join(", ")} carry only ${fewest}`);
	}
	return problems;
}

/** The numbers of a source that the conversion of its page changed: no reader of the page saw them. */
function alteredIn(task, source, numbers) {
	const file = join(task, "sources", source.id, "conversion.json");
	if (!existsSync(file)) return [];
	const altered = JSON.parse(readFileSync(file, "utf8")).altered ?? [];
	const lineOf = (at) => source.text.slice(0, at).split("\n").length;
	return numbers.filter((number) => altered.some((one) => one.line === lineOf(number.at) && numerals(number.text).some(({ text }) => text === one.number)));
}

/** The number of a source that was probably meant: the same unit, less than a tenth away. */
function nearest(number, sources) {
	const value = number.readings[0].value;
	const near = sources
		.flatMap((source) => source.numbers.filter((known) => known.unit === number.unit).map((known) => ({ id: source.id, text: known.text, off: Math.abs(known.readings[0].value - value) })))
		.filter(({ off }) => off > 0 && off < Math.abs(value) / 10)
		.sort((a, b) => a.off - b.off)[0];
	return near ? ` ${near.id} has ${near.text}.` : "";
}

/** `{ problems, sentences, counts, own }`; nothing is wrong when `problems` is empty. */
export function check(task, source, { page }) {
	const sources = sourcesOf(task).map((one) => {
		const found = read(one.text);
		const altered = alteredIn(task, one, found.numbers);
		return { ...one, ...found, numbers: found.numbers.filter((number) => !altered.includes(number)), altered, plain: flat(one.text) };
	});
	const problems = sources.filter((one) => one.changed).map((one) => `${one.id} (${one.origin}) is no longer what was kept: keep it again with --replace`);
	const { figures, problems: wrong } = declared(task, sources.flatMap((one) => one.numbers));
	problems.push(...wrong);
	const brief = existsSync(join(task, "brief.md")) ? datesIn(readFileSync(join(task, "brief.md"), "utf8")).dates : [];
	const given = [...brief, ...sources.flatMap((one) => datesIn(one.observed_at.slice(0, 10)).dates)];
	const counts = { numbers: 0, quotations: 0 };
	const own = new Set();
	const told = new Map();
	const sentences = sentencesOf(source, { page, known: sources });
	sentences.forEach((sentence, index) => {
		const tell = (text) => told.set(text, [...(told.get(text) ?? []), index]);
		for (const id of sentence.unknown) tell(`${id} is not among the kept sources.`);
		const pool = sentence.names.length ? sources.filter((one) => sentence.names.includes(one.id)) : sources;
		const others = sources.filter((one) => !pool.includes(one));
		const named = sentence.names.join(", ");
		sentence.own = [];
		const hold = (what, has, { declaredAs, missing }) => {
			if (pool.some(has)) return;
			const figure = declaredAs && figures.find(declaredAs);
			if (figure) {
				own.add(figure);
				sentence.own.push(figure);
				return;
			}
			const elsewhere = others.filter(has).map((one) => one.id);
			tell(elsewhere.length ? `${what} is in ${elsewhere.join(", ")}, not in ${named}, which the sentence names.` : missing());
		};
		for (const quote of sentence.quotes) {
			counts.quotations++;
			hold(`"${clip(quote, 60)}"`, (one) => hasQuote(one.plain, quote), { missing: () => `the words "${clip(quote, 60)}" are in no source in this order. Copy them, or take the marks off.` });
		}
		const { dates, numbers, literals } = read(sentence.figures);
		for (const date of dates) {
			counts.numbers++;
			if (given.some((known) => sameDate(date, known))) continue;
			hold(date.text, (one) => one.dates.some((known) => sameDate(date, known)), { declaredAs: (figure) => figure.date && sameDate(date, figure.date), missing: () => `the date ${date.text} is in no source.` });
		}
		for (const literal of literals) {
			counts.numbers++;
			hold(literal.text, (one) => one.literals.some((known) => known.text === literal.text), { missing: () => `${literal.text} is in no source.` });
		}
		const agrees = (number) => (known) => sameValue(number, known) && (!number.unit || !known.unit || number.unit === known.unit);
		for (const number of numbers) {
			// "12 345" is one number or two. It is read as one where a source has it so.
			if (number.parts && !sources.some((one) => one.numbers.some((known) => sameValue(number, known))) && !figures.some((figure) => figure.number && sameValue(number, figure.number))) continue;
			if (numbers.some((whole) => whole.parts?.includes(number) && (sources.some((one) => one.numbers.some((known) => sameValue(whole, known))) || figures.some((figure) => figure.number && sameValue(whole, figure.number))))) continue;
			counts.numbers++;
			const year = (known) => !number.unit || number.unit === "year" ? known.y !== undefined && number.readings.some(({ value }) => value === known.y) : false;
			if (given.some(year)) continue;
			hold(number.text, (one) => one.numbers.some(agrees(number)) || one.dates.some(year), {
				declaredAs: (figure) => (figure.number && agrees(number)(figure.number)) || (figure.date && year(figure.date)),
				missing: () => {
					const unlike = sources.flatMap((one) => one.numbers.filter((known) => sameValue(number, known)).map((known) => `${one.id} has it as ${known.unit}`))[0];
					const changed = sources.find((one) => one.altered.some(agrees(number)));
					if (changed) return `${number.text} stands only where the conversion of ${changed.id} changed a number of the page (conversion_altered_number, ${join("sources", changed.id, "conversion.json")}). Write a verified text of the page and keep it again with --text and --replace.`;
					return unlike ? `${number.text} is written as ${number.unit}; ${unlike}.` : `${number.text} is in no source.${nearest(number, sources)}`;
				},
			});
		}
	});
	for (const [text, [first, ...more]] of told) {
		const also = [...new Set(more)].filter((index) => index !== first).map((index) => index + 1);
		problems.push(`sentence ${first + 1}: ${text}\n    in: ${clip(sentences[first].text)}${also.length ? `\n    also in sentence ${also.join(", ")}` : ""}`);
	}
	return { problems, sentences, counts, own: [...own], sources };
}
