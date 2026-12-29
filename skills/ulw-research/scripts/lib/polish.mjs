// Corrections of language, applied one by one: each changes words, never a number, date, unit, name, link, source mark,
// quotation or word of doubt. What is refused stays as it was, with the reason.
import { datesIn, literalsIn, numbersIn } from "./figures.mjs";

const DOUBT = /\b(?:may|might|could|can|possibly|perhaps|probably|likely|unlikely|suggests?|appears?|seems?|about|around|approximately|roughly|nearly|almost|estimated?|up to|at least|at most|some|only|not|no|without|etwa|vielleicht|möglicherweise|wahrscheinlich|rund|bis zu|nicht|kein)\b|약|대략|가능|수도|보인다|추정|정도|최대|최소|않|없/giu;
const LINK = /https?:\/\/[^\s)<>"]+|\]\([^)]+\)|href="[^"]*"/g;
const MARK = /\[S\d+\]/g;
const QUOTED = /"[^"\n]+"|\u201c[^\u201d\n]+\u201d/g;

const all = (text, pattern) => [...text.matchAll(pattern)].map((hit) => hit[0].toLowerCase()).sort();
/** Words that start with a capital and do not start a sentence: the names in a text, near enough. */
const names = (text) => [...text.matchAll(/(?<![.!?:]\s|^|\n)(?<=\s)\p{Lu}[\p{L}\d&.-]*/gu)].map((hit) => hit[0]).sort();
const figures = (text) => {
	const { dates, rest } = datesIn(text);
	return [...dates.map((date) => date.text), ...numbersIn(rest).map((number) => `${number.text} ${number.unit ?? ""}`), ...literalsIn(rest).map((literal) => literal.text)].sort();
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const missing = (before, after) => before.filter((word) => !after.includes(word));

/** Why this edit may not be made, or undefined. Names are compared in the whole text, where a sentence start shows. */
export function refusal(before, after, text = before, next = after) {
	if (!same(figures(before), figures(after))) return "it changes a number, a date or a unit";
	if (!same(all(before, LINK), all(after, LINK))) return "it changes a link";
	if (!same(all(before, MARK), all(after, MARK))) return "it changes a source mark";
	if (!same(all(before, QUOTED), all(after, QUOTED))) return "it changes a quotation";
	const doubt = missing(all(before, DOUBT), all(after, DOUBT));
	if (doubt.length) return `it drops a word of doubt: ${doubt.join(", ")}`;
	const lost = missing(names(text), names(next));
	if (lost.length) return `it changes a name: ${lost.join(", ")}`;
	return undefined;
}

/** The share of words that differ between the two texts: an edit distance over words, by the longer text. */
export function churn(before, after) {
	const a = before.split(/\s+/).filter(Boolean);
	const b = after.split(/\s+/).filter(Boolean);
	let row = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		row = next;
	}
	return row[b.length] / Math.max(a.length, b.length, 1);
}

/** `{ text, applied, refused }` after trying each `{ before, after, reason }` on its own. */
export function polish(text, edits) {
	const applied = [];
	const refused = [];
	let current = text;
	for (const [index, edit] of edits.entries()) {
		const { before, after, reason } = edit ?? {};
		if (typeof before !== "string" || typeof after !== "string" || !before || typeof reason !== "string" || !reason.trim()) {
			refused.push({ edit: index + 1, why: "needs before, after and reason as text" });
			continue;
		}
		const found = current.split(before).length - 1;
		const next = current.replace(before, () => after);
		const why = found !== 1 ? (found ? `"${before.slice(0, 60)}" stands ${found} times; take more words around it` : `"${before.slice(0, 60)}" is not in the text`) : refusal(before, after, current, next);
		if (why) refused.push({ edit: index + 1, why, before });
		else {
			current = next;
			applied.push({ edit: index + 1, reason });
		}
	}
	return { text: current, applied, refused };
}
