// Judging a response: is it the page, a challenge, a stub or a block, and which WAF product sent it.
// Nothing here names a site. Site knowledge comes in only through the caller's selectors and hints.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const Verdict = Object.freeze({ STRONG_OK: "strong_ok", WEAK_OK: "weak_ok", CHALLENGE: "challenge", BLOCKED: "blocked", UNKNOWN: "unknown" });
export const isOk = (verdict) => verdict === Verdict.STRONG_OK || verdict === Verdict.WEAK_OK;

/** Product strings of WAFs and challenge pages, compared in lower case. Never a brand of a site. */
export const CHALLENGE_MARKERS = JSON.parse(readFileSync(join(here, "data", "markers.json"), "utf8"));
/** Below this many characters a body without positive proof counts as a stub. */
export const SMALL_BODY = 3000;
const INTERSTITIALS = ["<title>google search</title>"];

/** A small body whose only job is to send the reader back to the origin (refresh or script), which loops into the block. */
export function isRedirectStub(text, targetUrl) {
	if (!text || text.length >= SMALL_BODY) return false;
	const lower = text.toLowerCase();
	if (!(lower.includes('http-equiv="refresh"') || lower.includes("location.replace") || lower.includes("window.location"))) return false;
	if (targetUrl === undefined || targetUrl === null) return true;
	const host = targetUrl.split("//").at(-1).split("/")[0];
	return host === "" || lower.includes(host.toLowerCase());
}

// A minimal HTML reader: enough structure for CSS selectors on tags, ids, classes and attributes.
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW = new Set(["script", "style", "textarea", "title"]);
function elements(html) {
	const root = { tag: "#root", attrs: {}, parent: null };
	const all = [];
	let open = root;
	const tag = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/\s*([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
	const attribute = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
	for (let found = tag.exec(html); found; found = tag.exec(html)) {
		const [, closing, opening, rest, selfClosing] = found;
		if (closing) {
			const name = closing.toLowerCase();
			for (let node = open; node !== root; node = node.parent)
				if (node.tag === name) {
					open = node.parent;
					break;
				}
			continue;
		}
		if (!opening) continue;
		const name = opening.toLowerCase();
		const attrs = {};
		for (const [, key, double, single, bare] of (rest ?? "").matchAll(attribute)) attrs[key.toLowerCase()] = double ?? single ?? bare ?? "";
		const node = { tag: name, attrs, parent: open };
		all.push(node);
		if (RAW.has(name)) {
			const end = html.toLowerCase().indexOf(`</${name}`, tag.lastIndex);
			tag.lastIndex = end < 0 ? html.length : end;
			open = node;
		} else if (!selfClosing && !VOID.has(name)) open = node;
	}
	return all;
}

function parseCompound(text) {
	const parts = { tag: null, ids: [], classes: [], attrs: [] };
	const piece = /^(\*|[a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w:-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*(?:[iIsS]\s*)?)?\]/y;
	let at = 0;
	while (at < text.length) {
		piece.lastIndex = at;
		const found = piece.exec(text);
		if (!found || found[0] === "") throw new Error(`unsupported selector part: ${text.slice(at)}`);
		const [whole, tag, id, cls, attr, op, double, single, bare] = found;
		if (tag) parts.tag = tag === "*" ? null : tag.toLowerCase();
		else if (id) parts.ids.push(id);
		else if (cls) parts.classes.push(cls);
		else parts.attrs.push({ name: attr.toLowerCase(), op: op ?? null, value: double ?? single ?? bare ?? "" });
		at += whole.length;
	}
	return parts;
}

function parseSelector(text) {
	const steps = [];
	let combinator = " ";
	for (const token of text.trim().replace(/\s*>\s*/g, " > ").split(/\s+/)) {
		if (token === ">") {
			combinator = ">";
			continue;
		}
		steps.push({ combinator, ...parseCompound(token) });
		combinator = " ";
	}
	if (steps.length === 0) throw new Error("empty selector");
	return steps;
}

function matchesCompound(node, step) {
	if (step.tag && node.tag !== step.tag) return false;
	if (step.ids.some((id) => node.attrs.id !== id)) return false;
	const classes = (node.attrs.class ?? "").split(/\s+/);
	if (step.classes.some((name) => !classes.includes(name))) return false;
	return step.attrs.every(({ name, op, value }) => {
		const have = node.attrs[name];
		if (have === undefined) return false;
		if (op === null) return true;
		if (op === "=") return have === value;
		if (op === "~=") return have.split(/\s+/).includes(value);
		if (op === "|=") return have === value || have.startsWith(`${value}-`);
		if (value === "") return false;
		if (op === "^=") return have.startsWith(value);
		if (op === "$=") return have.endsWith(value);
		return have.includes(value);
	});
}

function matches(node, steps, index = steps.length - 1) {
	if (!matchesCompound(node, steps[index])) return false;
	if (index === 0) return true;
	const step = steps[index];
	if (step.combinator === ">") return node.parent?.tag !== "#root" && node.parent !== null && matches(node.parent, steps, index - 1);
	for (let up = node.parent; up && up.tag !== "#root"; up = up.parent) if (matches(up, steps, index - 1)) return true;
	return false;
}

/** The selectors that match somewhere in the body. Selectors this reader cannot parse count as not matched. */
export function selectorHits(body, selectors) {
	const nodes = elements(body);
	const hits = [];
	const unreadable = [];
	for (const selector of selectors) {
		try {
			const alternatives = selector.split(",").map(parseSelector);
			if (nodes.some((node) => alternatives.some((steps) => matches(node, steps)))) hits.push(selector);
		} catch {
			unreadable.push(selector);
		}
	}
	return { hits, unreadable };
}

const sensorUnresolved = (cookies) => typeof cookies?._abck === "string" && cookies._abck.includes("~-1~");

/**
 * Four layers, never site specific. Negative proof first: status, challenge markers, dead ends of archive routes (layer
 * 1.5), byte sizes known for challenge pages. Then positive proof: the caller's selectors make strong_ok; without them a
 * body of SMALL_BODY or more is only weak_ok. An unresolved Akamai sensor cookie demotes strong to weak.
 * `response` is `{ status, text, cookies }`.
 */
export function validate(response, { selectors, knownBadSizes, tolerance = 20, targetUrl } = {}) {
	const status = Number(response?.status ?? 0) || 0;
	const text = response?.text ?? "";
	const result = { verdict: Verdict.UNKNOWN, reasons: [], matchedSelectors: [], bodySize: text.length, status };
	if (status === 0 || status >= 400) return { ...result, verdict: Verdict.BLOCKED, reasons: [`status=${status}`] };
	const lower = text.toLowerCase();
	const markers = CHALLENGE_MARKERS.filter((marker) => lower.includes(marker.toLowerCase()));
	if (markers.length) return { ...result, verdict: Verdict.CHALLENGE, reasons: markers.slice(0, 3).map((marker) => `marker:${marker}`) };
	if (INTERSTITIALS.some((marker) => lower.includes(marker))) return { ...result, verdict: Verdict.CHALLENGE, reasons: ["interstitial_title"] };
	if (isRedirectStub(text, targetUrl)) return { ...result, verdict: Verdict.CHALLENGE, reasons: ["redirect_stub"] };
	for (const bad of knownBadSizes ?? []) if (Math.abs(text.length - bad) <= tolerance) return { ...result, verdict: Verdict.CHALLENGE, reasons: [`size_fp:${text.length}~${bad}`] };
	if (selectors?.length) {
		const { hits, unreadable } = selectorHits(text, selectors);
		const notes = unreadable.map((selector) => `selector_unsupported:${selector}`);
		if (hits.length === 0) return { ...result, verdict: Verdict.CHALLENGE, reasons: [...notes, "no_success_selector"] };
		if (sensorUnresolved(response.cookies)) return { ...result, verdict: Verdict.WEAK_OK, matchedSelectors: hits, reasons: [...notes, "abck_unresolved"] };
		return { ...result, verdict: Verdict.STRONG_OK, matchedSelectors: hits, reasons: notes };
	}
	if (text.length < SMALL_BODY) return { ...result, verdict: Verdict.CHALLENGE, reasons: [`tiny_body:${text.length}`] };
	return { ...result, verdict: Verdict.WEAK_OK, reasons: sensorUnresolved(response.cookies) ? ["abck_unresolved"] : [] };
}

/** Used when data/profiles.json is missing or unusable, so the chain still runs, carefully. */
export const DEFAULT_PROFILES = Object.freeze({
	unknown_challenge: {
		detectors: {},
		confidence_rules: { strong: 0, weak: 0 },
		capabilities_needed: ["needs_js_exec"],
		tls_impersonate_candidates: [
			["safari", "chrome", "firefox"],
			["safari_ios", "chrome_android"],
		],
		referer_strategies: ["self_root", "google_search", "none"],
		url_transform_order: ["original", "mobile_subdomain"],
		fallback_when_challenge: ["surrogate_wayback", "playwright_mcp", "playwright_real_chrome"],
	},
});

/** The WAF profiles, or the default with the reason the file could not be used. Never throws. */
export function loadProfiles(path = join(here, "data", "profiles.json")) {
	let loaded;
	try {
		loaded = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		return { profiles: { ...DEFAULT_PROFILES }, error: error.code === "ENOENT" ? `profiles not found at ${path}` : `profiles unreadable: ${error.message.slice(0, 200)}` };
	}
	if (typeof loaded !== "object" || loaded === null || !Object.keys(loaded).some((key) => !key.startsWith("_"))) return { profiles: { ...DEFAULT_PROFILES }, error: "profiles has no usable entries" };
	return { profiles: loaded, error: null };
}

export const loadProfile = (id, profiles) => profiles[id] ?? profiles.unknown_challenge ?? {};

const wildcard = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
function present(keys, patterns) {
	const lower = keys.map((key) => key.toLowerCase());
	return (patterns ?? []).filter((pattern) => (/[*?[]/.test(pattern) ? lower.some((key) => wildcard(pattern).test(key)) : lower.includes(pattern.toLowerCase())));
}

/**
 * A ranking of WAF profiles by the artifacts in a response (cookies, headers, server, body): never a single answer, because
 * a wrong single answer sends the whole plan the wrong way. Two signals (by default) give 0.9, one gives 0.6. With no
 * signal the list holds only `unknown_challenge` at 0.1. `response` is `{ text, headers, cookies }`.
 */
export function detect(response, profiles, minConfidence = 0) {
	const cookies = Object.keys(response?.cookies ?? {});
	const headers = Object.fromEntries(Object.entries(response?.headers ?? {}).map(([key, value]) => [key.toLowerCase(), String(value)]));
	const body = (response?.text ?? "").toLowerCase();
	const server = (headers.server ?? "").toLowerCase();
	const hits = [];
	for (const [id, profile] of Object.entries(profiles)) {
		if (id.startsWith("_")) continue;
		const found = profile?.detectors ?? {};
		const signals = [
			...present(cookies, found.cookie).map((hit) => `cookie:${hit}`),
			...present(Object.keys(headers), found.header).map((hit) => `header:${hit}`),
			...(found.server_contains ?? []).filter((needle) => server.includes(needle.toLowerCase())).map((needle) => `server:${needle}`),
			...(found.body ?? []).filter((needle) => body.includes(needle.toLowerCase())).map((needle) => `body:${needle}`),
		];
		if (signals.length === 0) continue;
		const rules = profile.confidence_rules ?? { strong: 2, weak: 1 };
		const confidence = signals.length >= (rules.strong ?? 2) ? 0.9 : signals.length >= (rules.weak ?? 1) ? 0.6 : 0.3;
		if (confidence >= minConfidence) hits.push({ profileId: id, confidence, signals });
	}
	hits.sort((a, b) => b.confidence - a.confidence);
	return hits.length ? hits : [{ profileId: "unknown_challenge", confidence: 0.1, signals: ["fallback"] }];
}
