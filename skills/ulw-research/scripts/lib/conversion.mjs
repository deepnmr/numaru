// Whether turning a page into text changed its numbers. A converter that glues a footnote onto a figure ("12" and a raised
// "3" become "123") or runs two table cells together ("1,200" and "3,400" become "1,2003,400") makes a number no reader of
// the page ever saw. Every numeral of the text has to stand in one text node of the page; tags always separate.
import { decode, tokens } from "./page.mjs";

const UNREAD = new Set(["script", "style", "head", "template", "svg", "noscript", "math"]);
const GROUP = "[,.'\u2019 ]";
/** A 1 to 3 digit lead with groups of three under one separator, or plain digits with one decimal mark. */
const NUMERAL = new RegExp(`(?<![\\p{L}\\d_])(?:\\d{1,3}(${GROUP})\\d{3}(?:\\1\\d{3})*(?:[.,]\\d+)?(?![\\d])|\\d+(?:[.,]\\d+)?)(?![\\d])`, "gu");
const spaces = (text) => text.replace(/[\u00a0\u202f\u2009\u2007]/g, " ");
export const numerals = (text) => [...spaces(text).matchAll(NUMERAL)].map((match) => ({ text: match[0], at: match.index }));

/** The numerals of the page's text nodes, and those of the attributes a Markdown link or picture may carry. */
function pageNumerals(html) {
	const prose = [];
	const attributes = [];
	let skipped;
	let ordered = 0;
	for (const { text, name, closes, rest } of tokens(html)) {
		if (text !== undefined) {
			if (!skipped) prose.push(...numerals(decode(text)).map(({ text: numeral }) => numeral));
			continue;
		}
		if (skipped) {
			if (closes && name === skipped) skipped = undefined;
			continue;
		}
		if (!closes && UNREAD.has(name)) skipped = name;
		if (!closes && name === "li") ordered++;
		for (const found of (rest ?? "").matchAll(/\b(?:href|src|alt|title)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi))
			attributes.push(...numerals(decode(found[1] ?? found[2] ?? found[3])).map(({ text: numeral }) => numeral));
	}
	return { prose, attributes, items: ordered };
}

const pool = (list) => {
	const counts = new Map();
	for (const item of list) counts.set(item, (counts.get(item) ?? 0) + 1);
	return {
		take: (item) => {
			const left = counts.get(item) ?? 0;
			if (left > 0) counts.set(item, left - 1);
			return left > 0;
		},
		rest: () => [...counts].flatMap(([item, left]) => Array(left).fill(item)),
	};
};

/** `{ altered, lost, raw_count, converted_count }`; `altered` names each numeral of the text that no text node of the page holds. */
export function probe(html, text) {
	const page = pageNumerals(html);
	const prose = pool(page.prose);
	const linked = pool(page.attributes);
	const altered = [];
	let converted = 0;
	let markers = 0;
	text.split("\n").forEach((raw, index) => {
		const line = decode(raw);
		// What only Markdown syntax holds: link and picture targets, labels of references and footnotes, numbered items.
		const exempt = [];
		const mark = (pattern, kind) => {
			for (const match of line.matchAll(pattern)) exempt.push([match.index, match.index + match[0].length, kind]);
		};
		mark(/\]\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)/g, "link");
		mark(/^\s*\[\^?[^\]]+\]:\s*\S*/g);
		mark(/\[\^[^\]]+\]|\]\[\d+\]/g);
		const item = /^\s*\(?(\d{1,4})[.)]\s/.exec(line);
		if (item && markers < page.items) {
			markers++;
			exempt.push([item.index, item.index + item[0].length]);
		}
		for (const { text: numeral, at } of numerals(line)) {
			converted++;
			const inside = exempt.find(([from, to]) => at >= from && at < to);
			if (inside?.[2] === "link" ? linked.take(numeral) || prose.take(numeral) : inside || prose.take(numeral)) continue;
			altered.push({ number: numeral, line: index + 1, context: line.slice(Math.max(0, at - 30), at + numeral.length + 30) });
		}
	});
	return { altered, lost: prose.rest(), raw_count: page.prose.length, converted_count: converted };
}

export const looksLikePage = (raw, name = "") => /\.x?html?$/i.test(name) || /^\s*(?:\ufeff)?<(?:!doctype|html|\?xml|head|body)/i.test(raw.subarray(0, 1024).toString("latin1"));
