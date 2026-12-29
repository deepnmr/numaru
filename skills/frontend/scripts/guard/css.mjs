// Reads style sheets, nested ones too, into flat rules that know where each declaration stands.
import { pieces } from "./color.mjs";

/** Comments become blanks, so that every position stays what it was. */
function withoutComments(text, slashes) {
	let out = "";
	let quote = "";
	let depth = 0;
	for (let at = 0; at < text.length; at++) {
		const char = text[at];
		const two = text.slice(at, at + 2);
		if (quote) {
			if (char === "\\") out += text[at++];
			else if (char === quote || char === "\n") quote = "";
		} else if (two === "/*" || (slashes && two === "//" && depth === 0)) {
			const end = two === "/*" ? text.indexOf("*/", at + 2) + 2 : text.indexOf("\n", at);
			const stop = end < at + 2 ? text.length : end;
			out += text.slice(at, stop).replace(/[^\n]/g, " ");
			at = stop - 1;
			continue;
		} else if (char === '"' || char === "'") quote = char;
		else if (char === "(") depth++;
		else if (char === ")" && depth > 0) depth--;
		out += text[at] ?? "";
	}
	return out;
}

// Lists within lists multiply. Nobody writes this many; a broken file might.
const MOST_SELECTORS = 1000;
const below = (parents, child) =>
	(parents.length === 0 ? pieces(child, ",") : pieces(child, ",").flatMap((part) => parents.map((parent) => (part.includes("&") ? part.replaceAll("&", parent) : `${parent} ${part}`)))).slice(0, MOST_SELECTORS);

/** Rules as { selectors, declarations: [{ name, value, at }], apply: [class], at }. `offset` is where the text begins in its file. */
export function readCss(source, { offset = 0, slashes = false } = {}) {
	const text = withoutComments(source, slashes);
	const rules = [];
	const open = [];
	let from = 0;
	let quote = "";
	let depth = 0;
	const statement = (end) => {
		const raw = text.slice(from, end);
		const at = offset + from + (raw.length - raw.trimStart().length);
		const words = raw.trim();
		const rule = open.at(-1);
		if (!rule || rule.selectors.length === 0 || !words) return;
		if (words.startsWith("@apply")) {
			rule.apply.push(...words.slice(6).split(/\s+/).filter((name) => name && name !== "!important"));
			rule.applyAt ??= at;
		} else if (words.indexOf(":") > 0 && !words.startsWith("@")) {
			const colon = words.indexOf(":");
			const name = words.slice(0, colon).trim();
			rule.declarations.push({ name: name.startsWith("--") ? name : name.toLowerCase(), value: words.slice(colon + 1).trim(), at });
		}
	};
	for (let at = 0; at < text.length; at++) {
		const char = text[at];
		if (quote) {
			if (char === "\\") at++;
			else if (char === quote || char === "\n") quote = "";
			continue;
		}
		if (char === '"' || char === "'") quote = char;
		else if (char === "(") depth++;
		else if (char === ")" && depth > 0) depth--;
		if (quote || depth > 0 || !"{};".includes(char)) continue;
		if (char === "{") {
			const raw = text.slice(from, at);
			const head = raw.trim();
			const parents = open.at(-1)?.selectors ?? [];
			const frames = open.at(-1)?.frames || /^@(-\w+-)?keyframes/.test(head);
			open.push({ selectors: frames ? [] : head.startsWith("@") ? parents : below(parents, head), declarations: [], apply: [], at: offset + from + (raw.length - raw.trimStart().length), frames });
		} else {
			statement(at);
			if (char === "}") {
				const done = open.pop();
				if (done && done.selectors.length > 0) rules.push(done);
			}
		}
		from = at + 1;
	}
	return rules;
}

/** The last part of a selector: which element it is about. */
export function subject(selector) {
	const last = selector.replace(/\s*[>+~]\s*/g, " ").trim().split(/\s+(?![^[(]*[\])])/).at(-1) ?? "";
	const bare = last.replace(/::?[\w-]+(\([^)]*\))?/g, "").replace(/\[[^\]]*\]/g, "");
	return {
		tag: /^[a-z][\w-]*/i.exec(bare)?.[0].toLowerCase() ?? "",
		names: bare.match(/[.#][\w-]+/g) ?? [],
		drawn: /::?(before|after)\b/i.test(last),
	};
}

/** Whether what is said about `general` also holds for `special`: .card for .card.wide. */
export const covers = (general, special) =>
	!general.drawn && (general.tag !== "" || general.names.length > 0) && (general.tag === "" || general.tag === special.tag) && general.names.every((name) => special.names.includes(name));
