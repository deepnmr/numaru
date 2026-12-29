// Reads single values out of raw HTML without a browser, a script or a request: og:<name>, meta:<name>, jsonld.<path>.

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const unescape = (text) =>
	text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (whole, decimal, hex, name) => {
		if (name) return NAMED[name.toLowerCase()] ?? whole;
		const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});

const attributes = (tag) => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)].map((found) => [found[1].toLowerCase(), found[2] ?? found[3] ?? found[4]]));
const isSelector = (text) => /^(?:og:|meta:|jsonld\.)./i.test(text);

/** `NAME=SELECTOR` of the command line as a pair, or undefined. */
export function parseField(text) {
	const at = text.indexOf("=");
	const [name, selector] = [text.slice(0, at), text.slice(at + 1)];
	return at > 0 && isSelector(selector) ? [name, selector] : undefined;
}

function follow(value, path) {
	for (const part of path.split(".")) {
		if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
		value = value[part];
	}
	return value;
}

/** `{ fields, missing, evidence }`; evidence holds up to three line numbers (from 1) where the value stands in the source. */
export function extractFields(html, wanted) {
	const metas = new Map();
	for (const [tag] of html.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
		const found = attributes(tag);
		for (const name of [found.property, found.name]) if (name && found.content !== undefined && !metas.has(name.toLowerCase())) metas.set(name.toLowerCase(), found.content);
	}
	const documents = [];
	for (const [, body] of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json\b[^>]*>([^]*?)<\/script>/gi))
		try {
			documents.push(...[JSON.parse(body)].flat());
		} catch {
			/* a broken block holds no value; what was asked of it is reported as missing */
		}
	const lines = html.split(/\r\n|\r|\n/);
	const result = { fields: {}, missing: [], evidence: {} };
	for (const [name, selector] of Object.entries(wanted)) {
		let raw;
		if (/^jsonld\./i.test(selector)) raw = documents.map((item) => follow(item, selector.slice(7))).find((value) => value !== undefined && value !== null);
		else raw = metas.get(selector.toLowerCase().replace(/^meta:/, ""));
		if (raw === undefined || raw === "") {
			result.missing.push(name);
			continue;
		}
		result.fields[name] = typeof raw === "string" && !/^jsonld\./i.test(selector) ? unescape(raw) : raw;
		const needle = typeof raw === "object" ? "" : String(raw).trim();
		result.evidence[name] = needle ? lines.flatMap((line, index) => (line.includes(needle) ? [index + 1] : [])).slice(0, 3) : [];
	}
	return result;
}
