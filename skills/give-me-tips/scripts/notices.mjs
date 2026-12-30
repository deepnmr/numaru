#!/usr/bin/env node
// Lists what numaru can show its user, read from the installed source: notices, status lines, messages in the
// conversation, commands and flags, each with its file and line and the feature it belongs to. Then tells which
// features are on for this user, with the settings in effect.
//   node notices.mjs [--find <the line the user saw>] [--feature <name>] [--layer <folder>] [--settings <file>] [--cwd <folder>]
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const usage = "usage: notices.mjs [--find <text>] [--feature <name>] [--layer <folder>] [--settings <file>] [--cwd <folder>]";
const here = dirname(fileURLToPath(import.meta.url));

function options(argv) {
	const found = { layer: resolve(here, "..", "..", ".."), settings: join(homedir(), ".numaru", "agent", "layer-data", "numaru", "settings.json"), cwd: process.cwd() };
	for (let index = 0; index < argv.length; index += 2) {
		const [flag, value] = [argv[index], argv[index + 1]];
		const key = { "--find": "find", "--feature": "feature", "--layer": "layer", "--settings": "settings", "--cwd": "cwd" }[flag];
		if (!key || value === undefined) throw new Error(usage);
		found[key] = ["layer", "settings", "cwd"].includes(key) ? resolve(value) : value;
	}
	return found;
}

/** Reads the string or template literal that starts at `at`; the parts of a template that are code become "…". */
export function literal(source, at) {
	const quote = source[at];
	if (!["'", '"', "`"].includes(quote)) return undefined;
	let text = "";
	for (let index = at + 1; index < source.length; index++) {
		const char = source[index];
		if (char === "\\") {
			const next = source[++index];
			text += { n: "\n", t: "\t", r: "" }[next] ?? next;
		} else if (char === quote) return { text, end: index + 1 };
		else if (quote === "`" && char === "$" && source[index + 1] === "{") {
			let depth = 0;
			for (index++; index < source.length; index++) {
				if (source[index] === "{") depth++;
				else if (source[index] === "}" && --depth === 0) break;
				else if (["'", '"', "`"].includes(source[index])) index = (literal(source, index)?.end ?? index + 1) - 1;
			}
			text += "…";
		} else if (quote !== "`" && char === "\n") return undefined;
		else text += char;
	}
	return undefined;
}
const skipSpace = (source, at) => {
	while (at < source.length && /\s/.test(source[at])) at++;
	return at;
};
/** The first argument at `at`: a literal, or the code up to the next comma or closing bracket at the same depth. */
function argument(source, at) {
	const start = skipSpace(source, at);
	const found = literal(source, start);
	if (found) {
		const after = skipSpace(source, found.end);
		if (source[after] === "," || source[after] === ")") return { ...found, literal: true };
	}
	let depth = 0;
	for (let index = start; index < source.length; index++) {
		const char = source[index];
		if (["'", '"', "`"].includes(char)) index = (literal(source, index)?.end ?? index + 1) - 1;
		else if ("([{".includes(char)) depth++;
		else if (")]}".includes(char)) {
			if (depth === 0) return { text: source.slice(start, index).trim(), end: index, literal: false };
			depth--;
		} else if (char === "," && depth === 0) return { text: source.slice(start, index).trim(), end: index, literal: false };
	}
	return { text: source.slice(start).trim(), end: source.length, literal: false };
}
const lineOf = (source, at) => source.slice(0, at).split("\n").length;
const near = (source, at, pattern, span = 400) => {
	const piece = source.slice(at, at + span);
	const match = pattern.exec(piece);
	return match ? at + match.index + match[0].length : undefined;
};

function innerLiterals(code) {
	const found = [];
	for (let index = 0; index < code.length; index++) {
		if (!["'", '"', "`"].includes(code[index])) continue;
		const piece = literal(code, index);
		if (!piece) continue;
		if (piece.text.replaceAll("…", "").trim().length >= 4) found.push(piece.text);
		index = piece.end - 1;
	}
	return found;
}

export function scanFile(source) {
	const found = [];
	const add = (kind, at, fields) => found.push({ kind, line: lineOf(source, at), ...fields });
	// Keep literal-returning formatters local: unrelated files can use the same helper name.
	const formatters = new Map();
	for (const match of source.matchAll(/\bconst\s+(\w+)\s*=\s*\([^()]*\)\s*=>\s*(?=["'`])/g)) {
		const value = literal(source, match.index + match[0].length);
		if (value && source[skipSpace(source, value.end)] === ";") formatters.set(match[1], value.text);
	}
	const wrappers = [];
	for (const match of source.matchAll(/\bui\s*\.\s*notify\s*\(/g)) {
		const first = argument(source, match.index + match[0].length);
		const level = argument(source, first.end + 1);
		const fields = { text: first.text, literal: first.literal, level: level.literal ? level.text : "info" };
		// A formatted message may be saved just before notify so an event can reuse it.
		if (!first.literal && formatters.size) {
			const saved = /\bconst\s+(\w+)\s*=\s*(\w+)\([^;]*\);\s*[\w.?]*$/.exec(source.slice(0, match.index));
			const called = saved?.[1] === first.text ? saved[2] : /^(\w+)\(/.exec(first.text)?.[1];
			if (formatters.has(called)) fields.pieces = [formatters.get(called)];
		}
		add("notice", match.index, fields);
		const wrapper = /(?:const|let)\s+(\w+)\s*=\s*\(\s*(?:\{[^}]*\}\s*:\s*\w+|(\w+))[^)]*\)\s*=>\s*[\w.?()]*$/.exec(source.slice(Math.max(0, match.index - 160), match.index));
		if (wrapper && (wrapper[2] === undefined || wrapper[2] === first.text)) wrappers.push(wrapper[1]);
	}
	for (const name of wrappers)
		for (const match of source.matchAll(new RegExp(`\\b${name}\\(\\s*(?=["'\`])`, "g"))) {
			const first = argument(source, match.index + match[0].length);
			const level = argument(source, first.end + 1);
			if (first.literal) add("notice", match.index, { text: first.text, literal: true, level: level.literal ? level.text : "info", via: name });
		}
	for (const match of source.matchAll(/\bsetStatus\s*\(/g)) {
		const slot = argument(source, match.index + match[0].length);
		const value = argument(source, slot.end + 1);
		if (value.text === "undefined") continue;
		add("status", match.index, { name: slot.text, text: value.text, literal: value.literal });
	}
	for (const match of source.matchAll(/\bsetWidget\s*\(/g)) {
		const slot = argument(source, match.index + match[0].length);
		const value = argument(source, slot.end + 1);
		if (value.text !== "undefined") add("widget", match.index, { name: slot.text, text: "", literal: false });
	}
	for (const match of source.matchAll(/display:\s*true/g)) {
		const start = source.lastIndexOf("{", match.index);
		const piece = source.slice(start, match.index);
		const type = /(?:type|customType):\s*(["'`][^"'`]*["'`]|\w+)/.exec(piece)?.[1];
		const textAt = near(source, start, /\btext:\s*/);
		const text = textAt !== undefined && textAt < match.index ? argument(source, textAt) : undefined;
		add("message", match.index, { name: type?.replace(/["'`]/g, ""), text: text?.text ?? "", literal: text?.literal ?? false });
	}
	for (const match of source.matchAll(/\bregister(Command|Flag)\s*\(/g)) {
		const name = argument(source, match.index + match[0].length);
		const at = near(source, name.end, /description:\s*/);
		const description = at === undefined ? undefined : argument(source, at);
		add(match[1] === "Command" ? "command" : "flag", match.index, { name: name.text, text: description?.text ?? "", literal: description?.literal ?? false });
	}
	const constants = Object.fromEntries([...source.matchAll(/\bconst\s+(\w+)\s*=\s*(["'`])/g)].flatMap((match) => {
		const value = literal(source, match.index + match[0].length - 1);
		return value ? [[match[1], value.text]] : [];
	}));
	return found
		.filter((item) => !/^\w+\s*:\s*\w/.test(item.name ?? ""))
		.map((item) => {
			const named = (value) => (value !== undefined && /^\w+$/.test(value) && value in constants ? constants[value] : value);
			const more = item.literal ? [] : /^\w+$/.test(item.text) && item.text in constants ? [constants[item.text]] : innerLiterals(item.text);
			return { ...item, ...(item.name === undefined ? {} : { name: named(item.name) }), ...(more.length > 0 ? { pieces: more } : {}) };
		})
		.sort((a, b) => a.line - b.line);
}

function sources(dir) {
	const found = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) found.push(...sources(path));
		else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts")) found.push(path);
	}
	return found.sort();
}

/** The feature modules of the layer, in setup order, with the file each one comes from. */
async function features(layer) {
	const file = join(layer, "src", "features.ts");
	const text = readFileSync(file, "utf8");
	const origin = Object.fromEntries([...text.matchAll(/import\s*\{\s*(\w+)\s*\}\s*from\s*"\.\/([^"]+)"/g)].map((match) => [match[1], `src/${match[2]}`]));
	const order = /export const features[^=]*=\s*\[([\s\S]*?)\]/.exec(text)?.[1].match(/\w+/g) ?? [];
	const workerOrder = /export const workerFeatures[^=]*=\s*\[([\s\S]*?)\]/.exec(text)?.[1].match(/\w+/g) ?? [];
	const warn = process.emitWarning;
	// Loading TypeScript may announce itself on stderr; the JSON on stdout is the answer.
	process.emitWarning = () => undefined;
	let loaded;
	try {
		loaded = await import(pathToFileURL(file).href);
	} finally {
		process.emitWarning = warn;
	}
	const workers = new Set(workerOrder.map((name) => loaded.features.find((_, index) => order[index] === name)?.name ?? name));
	return loaded.features.map((feature, index) => ({ name: feature.name, file: origin[order[index]], settings: feature.settings, inHelpers: workers.has(feature.name) }));
}

const isMap = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function merged(defaults, own) {
	if (!isMap(defaults) || !isMap(own)) return own === undefined ? defaults : own;
	const result = { ...defaults };
	for (const [key, value] of Object.entries(own)) result[key] = merged(defaults[key], value);
	return result;
}
function readSettings(path) {
	try {
		const value = JSON.parse(readFileSync(path, "utf8"));
		return isMap(value) ? { value, problem: undefined } : { value: {}, problem: "not an object" };
	} catch (error) {
		return { value: {}, problem: error.code === "ENOENT" ? undefined : String(error.message ?? error) };
	}
}

const normalize = (text) => text.toLowerCase().replace(/\s+/g, " ").trim();
const words = (text) => new Set(text.toLowerCase().match(/[\p{L}\p{N}@./-]{3,}/gu) ?? []);
/**
 * How well a shown line fits a notice, the best of: all fixed parts in order (their length); the line inside the text
 * (its length); the longest fixed part of eight characters or more inside the line (its length); half the length of
 * the shared words of four letters or more, when they are at least two and at least half of such words in the line.
 */
export function fit(shown, text) {
	const parts = text
		.split("…")
		.map(normalize)
		.filter((part) => part.length > 0);
	if (parts.length === 0) return 0;
	const line = normalize(shown);
	const pattern = new RegExp(parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*?"));
	if (pattern.test(line)) return parts.join("").length;
	const whole = parts.join(" ");
	if (line.length >= 8 && whole.includes(line)) return line.length;
	const part = Math.max(0, ...parts.filter((piece) => piece.trim().length >= 8 && line.includes(piece.trim())).map((piece) => piece.trim().length));
	const long = [...words(line)].filter((word) => word.length >= 4);
	const shared = long.filter((word) => words(whole).has(word));
	return Math.max(part, shared.length < 2 || shared.length * 2 < long.length ? 0 : shared.join("").length / 2);
}

export async function main(argv) {
	const opts = options(argv);
	const known = await features(opts.layer);
	const fileFeature = (file) => {
		const exact = known.filter((feature) => feature.file === file).map((feature) => feature.name);
		if (exact.length > 0) return exact;
		const folder = dirname(file);
		const same = known.filter((feature) => feature.file && dirname(feature.file) === folder && folder !== "src").map((feature) => feature.name);
		return same.length > 0 ? same : ["(shared)"];
	};
	const texts = sources(join(opts.layer, "src")).map((path) => [relative(opts.layer, path).replaceAll("\\", "/"), readFileSync(path, "utf8")]);
	// A text made by a function elsewhere (recollection(nudges)) is found by the literals of that function.
	const made = new Map();
	for (const [, source] of texts)
		for (const match of source.matchAll(/\bfunction\s+(\w+)\s*\(/g)) made.set(match[1], innerLiterals(source.slice(match.index, match.index + 1500)));
	let items = texts.flatMap(([file, source]) =>
		scanFile(source).map((item) => {
			const called = item.literal ? undefined : /^(?:await\s+)?(\w+)\(/.exec(item.text)?.[1];
			const pieces = [...(item.pieces ?? []), ...(called && made.has(called) ? made.get(called) : [])];
			return { ...item, ...(pieces.length > 0 ? { pieces } : {}), file, feature: fileFeature(file) };
		}),
	);
	if (opts.feature) items = items.filter((item) => item.feature.includes(opts.feature));
	if (opts.find) {
		items = items
			.map((item) => {
				const texts = [item.literal ? item.text : "", ...(item.pieces ?? []), item.kind === "command" || item.kind === "flag" ? `${item.name}…${item.text}` : ""];
				return { ...item, fit: Math.max(...texts.map((text) => fit(opts.find, text))) };
			})
			.filter((item) => item.fit > 0)
			.sort((a, b) => b.fit - a.fit)
			.slice(0, 10);
	}
	const { value: own, problem } = readSettings(opts.settings);
	const disabled = Array.isArray(own.disabled) ? own.disabled : [];
	const version = (() => {
		try {
			return JSON.parse(readFileSync(join(opts.layer, "layer.json"), "utf8")).version;
		} catch {
			return undefined;
		}
	})();
	return {
		layer: opts.layer,
		version,
		settingsFile: opts.settings,
		settingsProblem: problem ?? null,
		features: known
			.filter((feature) => !opts.feature || feature.name === opts.feature)
			.map((feature) => {
				const changed = isMap(own[feature.name]) ? own[feature.name] : {};
				const effective = feature.settings ? merged(feature.settings.defaults ?? {}, changed) : {};
				const forHere = isMap(effective.projects) ? effective.projects[opts.cwd] : undefined;
				return { name: feature.name, on: !disabled.includes(feature.name), file: feature.file, inHelpers: feature.inHelpers, changed: Object.keys(changed), settings: effective, ...(forHere ? { thisProject: forHere } : {}) };
			}),
		items,
	};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).then(
		(result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`),
		(error) => {
			process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
			process.exit(2);
		},
	);
}
