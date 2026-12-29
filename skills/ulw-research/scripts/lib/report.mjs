// A report as a list of sentences, each with the sources it names, its quotations, and its text without what only looks
// like a figure: addresses, file names, marks of sources, numbers of headings.
import { basename } from "node:path";
import { pageText } from "./page.mjs";

const QUOTED = /"([^"]*)"|\u201c([^\u201c\u201d]*)\u201d|\u201e([^\u201c\u201d\u201e]*)[\u201c\u201d]|\u00ab([^\u00ab\u00bb]*)\u00bb|\u300c([^\u300c\u300d]*)\u300d|\u300e([^\u300e\u300f]*)\u300f/g;
const ENDS = /[.!?\u3002\uff01\uff1f]["\u201d\u2019\u00bb\u300d\u300f)\]]*(?:\s*\[[^\]]{1,80}\])*\s+(?=[^\s\p{Ll}])/gu;
const SHORTENED = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|approx|ca|no|nr|vol|fig|p|pp|dr|mr|mrs|ms|prof|st|inc|ltd|co|bzw|z\.b|\p{Lu}|\d{1,2})\.$/iu;
const words = (text) => text.match(/[\p{L}\d]+(?:[.,'\u2019-][\p{L}\d]+)*/gu)?.length ?? 0;
const han = (text) => text.match(/[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0;

/** Compared as a reader does: without marks of layout, with one kind of quotation mark and dash, without regard to capitals. */
export const flat = (text) =>
	text
		.replace(/\^\[[^\]\n]{1,6}\]/g, "")
		.normalize("NFKC")
		.replace(/[\u2018\u2019\u201a\u2032]/g, "'")
		.replace(/[\u201c\u201d\u201e\u00ab\u00bb]/g, '"')
		.replace(/[\u2010-\u2015\u2212]/g, "-")
		.replace(/\^/g, "")
		.replace(/[*_`#>|\\]/g, " ")
		.replace(/\s+/g, " ")
		.replace(/ (?=[.,;:!?%)])/g, "")
		.trim()
		.toLowerCase();

function* markdownBlocks(source) {
	const text = source
		.replace(/^\ufeff?---\n[^]*?\n---\n/, "")
		.replace(/<!--[^]*?-->/g, "")
		.replace(/^(```|~~~)[^]*?^\1[^\n]*$/gm, "")
		.replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
		.replace(/^\s{0,3}\[[^\]\n]+\]:\s+\S+.*$/gm, "")
		.replace(/\[([^\]\n]+)\]\(([^()\s]+)(?:\s+"[^"\n]*")?\)/g, "$1 \ue000$2\ue001");
	let open;
	for (const raw of [...text.split(/\r?\n/), ""]) {
		const line = raw.replace(/^(?:\s*>)+\s?/, "");
		const heading = /^\s{0,3}#{1,6}\s+(.*?)#*\s*$/.exec(line);
		const row = /^\s*\|.*\|\s*$/.test(line);
		const item = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
		if (open && (heading || row || item || !line.trim() || /^\s*[-=*_]{3,}\s*$/.test(line))) {
			yield open;
			open = undefined;
		}
		if (heading) yield { text: heading[1], heading: true };
		else if (row) {
			if (!/^[\s|:-]+$/.test(line)) yield { text: line.trim().replace(/^\||\|$/g, ""), row: true };
		} else if (item) open = { text: item[1] };
		else if (line.trim() && !/^\s*[-=*_]{3,}\s*$/.test(line)) open = { text: open ? `${open.text} ${line.trim()}` : line.trim() };
	}
}

const blocks = (source, page) =>
	page
		? pageText(source).split("\n").map((text) => ({ text, row: text.includes(" | ") }))
		: [...markdownBlocks(source)].map((block) => ({ ...block, text: /<\/?[a-z]/i.test(block.text) ? pageText(block.text).replace(/\n/g, " ") : block.text }));

/** What stands between quotation marks and is long enough to be somebody's words: three words, or eight signs of Korean, Chinese or Japanese. */
const quotations = (text) =>
	[...text.matchAll(QUOTED)]
		.map((match) => ({ at: match.index, whole: match[0], text: match.slice(1).find((part) => part !== undefined).replace(/\ue000[^\ue001]*\ue001/g, "") }))
		.map((quote) => ({ ...quote, judged: words(quote.text) >= 3 || han(quote.text) >= 8 }));

function split({ text, row }) {
	if (row) return [text];
	const spans = quotations(text).map(({ at, whole }) => [at, at + whole.length]);
	const parts = [];
	let from = 0;
	for (const match of text.matchAll(ENDS)) {
		const end = match.index + match[0].length;
		if (spans.some(([a, b]) => match.index > a && end <= b - 1) || SHORTENED.test(text.slice(Math.max(0, match.index - 12), match.index + 1))) continue;
		parts.push(text.slice(from, end));
		from = end;
	}
	return [...parts, text.slice(from)].filter((part) => part.trim());
}

const blank = (text, ...patterns) => patterns.reduce((rest, pattern) => rest.replace(pattern, (part) => " ".repeat(part.length)), text);
const LOOKS = [
	/\ue000[^\ue001]*\ue001/g,
	/\bhttps?:\/\/[^\s|<>")\]]+/gi,
	/\b10\.\d{4,9}\/[^\s|)\]]+|\barXiv:\S+/gi,
	/`[^`]*[/\\][^`]*`|(?<![\w.~/-])(?:[\w.~-]*\/)+[\w-][\w.-]*\.[a-z]\w{0,4}\b|(?<![\w.-])[\w-]+(?:\.[\w-]+)*\.(?:md|html?|csv|tsv|json|txt|pdf|docx?|xlsx?|png|jpe?g|svg|m?js|ts|py)\b/gi,
	/\[\^?\d+(?:\s*[,\u2013-]\s*\d+)*\]|\[\^[\w-]+\]/g,
	/\bS\d+\b/g,
	/\b(?:fig(?:ure|\.)|table|section|chapter|step|appendix|part|pages?|pp?\.|abbildung|tabelle|abschnitt|seite)\s*\d+(?:\.\d+)*(?:\s*[-\u2013]\s*\d+)?/gi,
	/(?:표|그림|제)\s?\d+(?:\.\d+)*(?:\s?[장절조항])?(?![\d.,%])|(?<!\d)\d+\s?(?:쪽|페이지)/g,
];

function named(text, known) {
	const ids = new Set();
	const unknown = new Set();
	const add = (id, sure) => (known.some((source) => source.id === id) ? ids : sure ? unknown : new Set()).add(id);
	for (const [, first, last] of text.matchAll(/\bS(\d+)\s?[-\u2013]\s?S(\d+)\b/g)) for (let n = Number(first); n <= Math.min(Number(last), Number(first) + 99); n++) add(`S${n}`, true);
	for (const [, group] of text.matchAll(/\[([^[\]]*)\]/g)) if (/^\s*S\d+(?:\s*[,;\u2013-]\s*S\d+)*\s*$/.test(group)) for (const id of group.match(/S\d+/g)) add(id, true);
	for (const [id] of text.matchAll(/\bS\d+\b/g)) add(id, false);
	for (const { id, origin } of known) {
		const name = origin.startsWith("command: ") ? "" : basename(origin.replace(/[?#].*$/, ""));
		if (text.includes(origin) || (/\.\w+$/.test(name) && new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(text))) ids.add(id);
	}
	return { ids: [...ids], unknown: [...unknown] };
}

/** `[{ text, names, unknown, quotes, figures, long }]`: `figures` is the text in which numbers are looked for, `long` says that it can be read as a statement. */
export function sentencesOf(source, { page, known }) {
	return blocks(source, page).flatMap((block) =>
		split(block).map((part) => {
			const { ids, unknown } = named(part, known);
			const quotes = quotations(part).filter((quote) => quote.judged);
			let figures = blank(part, ...LOOKS);
			for (const { at, whole } of quotes) figures = figures.slice(0, at) + " ".repeat(whole.length) + figures.slice(at + whole.length);
			if (block.heading) figures = figures.replace(/^\s*\d+(?:\.\d+)*[.):]?\s/, (part) => " ".repeat(part.length));
			const text = part.replace(/\ue000[^\ue001]*\ue001/g, "").replace(/\*\*|__|`|(?<![\w*])[*_](?=\S)|(?<=\S)[*_](?![\w*])/g, "").replace(/\s+/g, " ").trim();
			return { text, names: ids, unknown, quotes: quotes.map((quote) => quote.text), figures: figures.replace(/\*\*|__/g, "  "), long: words(text) >= 3 || han(text) >= 6 };
		}),
	);
}
