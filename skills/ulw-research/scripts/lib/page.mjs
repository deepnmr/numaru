// What a reader sees of a page, line by line: no markup, no styles, nothing that is hidden from everybody. A block is a
// line, a cell ends with " | ", and a raised digit gets a mark so that a footnote never becomes part of a number.

const NAMED = {
	amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", ensp: " ", emsp: " ", thinsp: "\u2009", shy: "", ndash: "\u2013", mdash: "\u2014", minus: "\u2212", hellip: "\u2026",
	lsquo: "\u2018", rsquo: "\u2019", sbquo: "\u201a", ldquo: "\u201c", rdquo: "\u201d", bdquo: "\u201e", laquo: "\u00ab", raquo: "\u00bb", euro: "\u20ac", pound: "\u00a3", yen: "\u00a5", cent: "\u00a2",
	deg: "\u00b0", plusmn: "\u00b1", times: "\u00d7", middot: "\u00b7", bull: "\u2022", micro: "\u00b5", sup2: "\u00b2", sup3: "\u00b3", frac12: "\u00bd", frac14: "\u00bc", frac34: "\u00be", le: "\u2264", ge: "\u2265",
	ne: "\u2260", asymp: "\u2248", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", auml: "\u00e4", ouml: "\u00f6", uuml: "\u00fc", Auml: "\u00c4", Ouml: "\u00d6", Uuml: "\u00dc", szlig: "\u00df", eacute: "\u00e9",
	egrave: "\u00e8", agrave: "\u00e0", ccedil: "\u00e7", aring: "\u00e5", Aring: "\u00c5", oslash: "\u00f8", aelig: "\u00e6", ntilde: "\u00f1",
};
export const decode = (text) =>
	text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]{2,8}\d{0,2}));/gi, (whole, hex, decimal, name) => {
		if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : whole;
		const code = Number.parseInt(hex ?? decimal, hex ? 16 : 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});

const UNREAD = new Set(["script", "style", "svg", "noscript", "template", "head", "math", "object", "iframe", "textarea", "select"]);
const EMPTY = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const INLINE = new Set(["a", "abbr", "acronym", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i", "ins", "kbd", "label", "mark", "output", "q", "s", "samp", "small", "span", "strike", "strong", "time", "tt", "u", "var", "wbr", "img"]);
// These end without a closing tag as soon as one of the same kind begins or the parent ends.
const LOOSE = new Set(["p", "li", "td", "th", "tr", "dt", "dd", "option"]);
// Where a raised text ends; becomes a space before a digit and nothing elsewhere.
const RAISED = "\u2060";
const HIDES = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|content-visibility\s*:\s*hidden)\b/i;

export function* tokens(html) {
	let at = 0;
	while (at < html.length) {
		const open = html.indexOf("<", at);
		if (open < 0) return yield { text: html.slice(at) };
		if (open > at) yield { text: html.slice(at, open) };
		if (html.startsWith("<!--", open)) {
			const end = html.indexOf("-->", open + 4);
			at = end < 0 ? html.length : end + 3;
			continue;
		}
		if (html.indexOf(">", open) < 0) return yield { text: html.slice(open) };
		const tag = /<(\/?)([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/iy;
		tag.lastIndex = open;
		const found = tag.exec(html);
		if (found) {
			yield { name: found[2].toLowerCase(), closes: found[1] === "/", rest: found[3] };
			at = tag.lastIndex;
			continue;
		}
		const other = /^<[!?/]/.test(html.slice(open, open + 2)) ? html.indexOf(">", open) : -1;
		if (other < 0) yield { text: "<" };
		at = other < 0 ? open + 1 : other + 1;
	}
}

export const attribute = (rest, name) => {
	const found = new RegExp(`(?:^|[\\s"'])${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+)))?(?=[\\s/"']|$)`, "i").exec(rest);
	return found ? decode(found[1] ?? found[2] ?? found[3] ?? "") : undefined;
};

/** The style elements that hold for every medium. Searched by hand: a torn page of many openings must not cost minutes. */
function* sheets(html) {
	const lower = html.toLowerCase();
	for (let open = lower.indexOf("<style"); open >= 0; ) {
		const start = lower.indexOf(">", open);
		const end = start < 0 ? -1 : lower.indexOf("</style", start);
		if (end < 0) return;
		if (!/\smedia\s*=/.test(lower.slice(open, start))) yield html.slice(start + 1, end);
		open = lower.indexOf("<style", end);
	}
}

/** Tags, classes and ids that a rule of the page itself hides without any condition. */
function hiddenByRule(html) {
	const names = new Set();
	for (const sheet of sheets(html)) {
		let plain = "";
		let depth = 0;
		let within = false;
		for (const part of sheet.replace(/\/\*[^]*?\*\//g, "").split(/(?<=[{};])/)) {
			if (depth === 0) within = /^\s*@/.test(part) && part.endsWith("{");
			if (depth === 0 || !within) plain += part;
			if (part.endsWith("{")) depth++;
			if (part.endsWith("}")) depth = Math.max(0, depth - 1);
			if (depth === 0) within = false;
		}
		for (const [, selectors, body] of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g))
			if (HIDES.test(body)) for (const one of selectors.split(",").map((selector) => selector.trim())) if (/^[.#]?[\w-]+$/.test(one)) names.add(one);
	}
	return names;
}

/** The visible text of a page. */
export function pageText(html) {
	const rules = hiddenByRule(html);
	const hides = (name, rest) =>
		UNREAD.has(name) ||
		rules.has(name) ||
		(attribute(rest, "hidden") ?? "until-found").toLowerCase() !== "until-found" ||
		attribute(rest, "aria-hidden") === "true" ||
		(name === "dialog" && attribute(rest, "open") === undefined) ||
		HIDES.test(attribute(rest, "style") ?? "") ||
		(attribute(rest, "class") ?? "").split(/\s+/).some((one) => rules.has(`.${one}`)) ||
		rules.has(`#${attribute(rest, "id")}`);
	let out = "";
	let skipped;
	let depth = 0;
	for (const { text, name, closes, rest } of tokens(html)) {
		if (skipped) {
			if (name === undefined) continue;
			const loose = LOOSE.has(skipped);
			if (name === skipped && !closes && !loose) depth++;
			else if (name === skipped && closes && --depth === 0) skipped = undefined;
			if (!loose || !skipped || (closes ? INLINE.has(name) : name !== skipped)) continue;
			skipped = undefined;
		}
		if (text !== undefined) {
			out += decode(text).replace(/[ \t\r\n]+/g, " ");
			continue;
		}
		if (!closes && !EMPTY.has(name) && hides(name, rest)) {
			[skipped, depth] = [name, 1];
			if (!INLINE.has(name)) out += "\n";
			continue;
		}
		if (name === "sup") out += closes ? RAISED : "^";
		else if (name === "td" || name === "th") out += closes ? "" : " | ";
		else if (name !== "sub" && !INLINE.has(name)) out += "\n";
	}
	return tidy(out.replace(new RegExp(`${RAISED}(?=\\d)`, "g"), " "));
}

/** Without characters nobody sees, without blank lines and with one space where there were several. */
export const tidy = (text) =>
	text
		.replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
		.split(/\r?\n|\f/)
		.map((line) => line.replace(/[ \t]+/g, " ").replace(/^ ?\| /, "").trim())
		.filter(Boolean)
		.join("\n");

/** A table of commas or tabs, or JSON: what separates values must not look like a group of thousands. */
export const cells = (text) => text.replace(/"(?:[^"\\\n]|\\.|"")*"|[,\t]/g, (part) => (part.length > 1 ? part : " | "));
