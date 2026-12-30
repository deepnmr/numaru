#!/usr/bin/env node
// Finds the local sessions of coding agents and prints them as JSON.
//   node sessions.mjs list [filters]
//   node sessions.mjs find|search <words> | --query <words>... [filters]
//   node sessions.mjs read|get <id or id prefix>... [filters]
//   node sessions.mjs tail|head --path <transcript> | <id or id prefix> [--max-bytes <n>] [filters]
// Filters: --platform <key>... --root <folder>... --from <date> --to <date> --cwd <text> --model <text> --limit <n>
//          --workers <n> --include-subagents
import { statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { allLines, asMap, dateBound, home, instant, publicFields, userText } from "./lib/common.mjs";
import { claude, codex, numaru, opencode, piFamily } from "./lib/main-stores.mjs";
import * as more from "./lib/other-stores.mjs";
import { SLICE_LIMIT, slice } from "./lib/slice.mjs";

export const PLATFORMS = {
	codex,
	claude,
	numaru,
	senpi: piFamily.senpi,
	"oh-my-pi": piFamily["oh-my-pi"],
	"gajae-code": piFamily["gajae-code"],
	mitdol: piFamily.mitdol,
	opencode,
	openclaw: more.openclaw,
	droid: more.droid,
	amp: more.amp,
	gemini: more.gemini,
	kimi: more.kimi,
	qwen: more.qwen,
	codebuff: more.codebuff,
	"roo-code": more.rooCode,
	"kilo-code": more.kiloCode,
	cline: more.cline,
	kodu: more.kodu,
	"cursor-cli": more.cursorCli,
	aider: more.aider,
	"kilo-cli": more.kiloCli,
	hermes: more.hermes,
	goose: more.goose,
	crush: more.crush,
	zed: more.zed,
	kiro: more.kiro,
	aside: more.aside,
	agy: more.agy,
};

const aliasesByStore = {
	numaru: ["nmr"],
	"cursor-cli": ["cursor"],
	droid: ["factory"],
	"roo-code": ["roo", "roocode"],
	"kilo-code": ["kilocode"],
	"kilo-cli": ["kilo"],
	"oh-my-pi": ["omp", "ohmypi", "oh_my_pi"],
	"gajae-code": ["gjc", "gajae", "gajaecode"],
	aside: ["aside-browser"],
	agy: ["antigravity"],
	senpi: ["pi"],
};
export const ALIASES = Object.fromEntries(
	Object.entries(aliasesByStore).flatMap(([store, names]) => names.map((name) => [name, store])),
);

const script = fileURLToPath(import.meta.url);
const placeOf = (text) => resolve(text.startsWith("~") ? home() + text.slice(1) : text);
const usage =
	"usage: sessions.mjs list|find|search|read|get|tail|head [words|ids...] [--path FILE] [--max-bytes N] [--query TEXT ...] [--platform NAME ...] [--root PATH ...] [--from DATE] [--to DATE] [--cwd TEXT] [--model TEXT] [--limit N] [--workers N] [--include-subagents]";

function options(argv) {
	const args = [...argv];
	const command = { find: "search", read: "get" }[args[0]] ?? args[0];
	if (!["list", "search", "get", "tail", "head"].includes(command)) throw new Error(args[0] === undefined ? usage : `unknown command: ${args[0]}\n${usage}`);
	args.shift();
	const found = { command, roots: [], queries: [], platforms: [], limit: 20, workers: Math.min(Math.max(availableParallelism() * 4, 8), 64), subagents: false, rest: [] };
	const value = (index) => {
		const next = args[index + 1];
		if (next === undefined) throw new Error(`${args[index]} needs a value\n${usage}`);
		return next;
	};
	const count = (flag, text, least) => {
		const number = Number(text);
		if (!Number.isInteger(number) || number < least) throw new Error(`${flag} takes a whole number from ${least} on`);
		return number;
	};
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === "--include-subagents") found.subagents = true;
		else if (["--root", "--query", "--platform", "--from", "--to", "--cwd", "--model", "--limit", "--workers", "--path", "--max-bytes"].includes(arg)) {
			const text = value(index++);
			if (arg === "--root") found.roots.push(placeOf(text));
			else if (arg === "--path") found.path = placeOf(text);
			else if (arg === "--max-bytes") {
				found.maxBytes = count(arg, text, 1);
				if (found.maxBytes > SLICE_LIMIT) throw new Error(`--max-bytes is at most ${SLICE_LIMIT}`);
			}
			else if (arg === "--query") found.queries.push(text);
			else if (arg === "--platform") {
				const name = text.trim().toLowerCase();
				if (name.includes(",")) throw new Error("Give one platform per flag, for example: --platform numaru --platform claude");
				const key = ALIASES[name] ?? name;
				if (!(key in PLATFORMS)) throw new Error(`unknown platform: ${text}. Known: ${Object.keys(PLATFORMS).join(", ")}`);
				found.platforms.push(key);
			} else if (arg === "--from") found.from = dateBound(text);
			else if (arg === "--to") found.to = dateBound(text, true);
			else if (arg === "--cwd") found.cwd = text.toLowerCase();
			else if (arg === "--model") found.model = text.toLowerCase();
			else if (arg === "--limit") found.limit = count(arg, text, 0);
			else found.workers = Math.max(count(arg, text, 0), 1);
		} else found.rest.push(arg);
	}
	if (found.platforms.length === 0) found.platforms = Object.keys(PLATFORMS);
	return found;
}

const linkage = (item) => Number(item.parent_id !== null) + Number(item.agent !== null);
/** One record per platform and id. The one that knows its parent or label wins; prompts read by its twin are kept. */
function dedupe(sessions) {
	const found = new Map();
	for (const item of sessions) {
		const key = `${item.platform}\u0000${item.id}`;
		const current = found.get(key);
		if (!current) {
			found.set(key, item);
			continue;
		}
		const [winner, twin] = linkage(item) > linkage(current) ? [item, current] : [current, item];
		found.set(key, winner.user_messages === undefined && twin.user_messages !== undefined ? { ...winner, user_messages: twin.user_messages } : winner);
	}
	return [...found.values()];
}
export async function scan(platforms, roots, workers) {
	const lanes = [...new Set(platforms)].map((name) => PLATFORMS[name]);
	const results = await Promise.all(lanes.map((lane) => lane(roots, workers).catch(() => [])));
	return dedupe(results.flat());
}

const time = (item) => instant(item.created_at) ?? -Infinity;
function filtered(sessions, opts) {
	return sessions.filter((item) => {
		const stamp = instant(item.created_at);
		if (opts.from !== undefined && stamp !== undefined && stamp < opts.from) return false;
		if (opts.to !== undefined && stamp !== undefined && stamp >= opts.to) return false;
		if (opts.cwd !== undefined && !(item.cwd ?? "").toLowerCase().includes(opts.cwd)) return false;
		return !(opts.model !== undefined && !(item.model ?? "").toLowerCase().includes(opts.model));
	});
}
const keyOf = (platform, id) => `${platform}\u0000${id}`;
function childCounts(sessions) {
	const counts = new Map();
	for (const item of sessions) if (item.parent_id !== null) counts.set(keyOf(item.platform, item.parent_id), (counts.get(keyOf(item.platform, item.parent_id)) ?? 0) + 1);
	return counts;
}
const hint = (item) => `node ${script} read ${item.id} --platform ${item.platform}`;
const annotated = (item, counts) => ({ ...publicFields(item), subagent_count: counts.get(keyOf(item.platform, item.id)) ?? 0, detail_hint: hint(item), ...(item.path.endsWith(".jsonl") ? { tail_hint: `node ${script} tail --path ${JSON.stringify(item.path)}` } : {}) });

function snippet(value, needle) {
	const start = Math.max(value.toLowerCase().indexOf(needle) - 60, 0);
	return value.slice(start, Math.min(start + 160, value.length));
}
/** Why a session matches a query: each field that holds it, else the first earlier user prompt that does. */
function reasons(item, query) {
	const needle = query.toLowerCase();
	const fields = [
		["platform", item.platform],
		["id", item.id],
		["path", item.path],
		["cwd", item.cwd ?? ""],
		["provider", item.provider ?? ""],
		["model", item.model ?? ""],
		["agent", item.agent ?? ""],
		["first_user_message", item.first_user_message],
		["last_user_message", item.last_user_message],
	];
	const found = fields.filter(([, value]) => value.toLowerCase().includes(needle)).map(([field, value]) => ({ query, platform: item.platform, field, snippet: snippet(value, needle) }));
	if (found.length > 0) return found;
	const prompt = (item.user_messages ?? []).find((message) => message.toLowerCase().includes(needle));
	return prompt ? [{ query, platform: item.platform, field: "user_message", snippet: snippet(prompt, needle) }] : [];
}

async function events(item) {
	if (item.path.endsWith(".jsonl")) return allLines(item.path);
	const made = [];
	if (item.first_user_message) made.push({ type: "message", message: { role: "user", content: item.first_user_message } });
	if (item.last_user_message && item.last_user_message !== item.first_user_message) made.push({ type: "message", message: { role: "user", content: item.last_user_message } });
	return made;
}
function promptEdges(item, rows) {
	let first = item.first_user_message;
	let last = item.last_user_message || item.first_user_message;
	for (const row of rows) {
		const prompt = userText(row, asMap(row.message) ?? asMap(row.payload) ?? {});
		if (prompt) {
			first ||= prompt;
			last = prompt;
		}
	}
	return [first, last];
}

const isFile = (path) => {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
};
/** The one transcript to take a piece of: the named file without any scan, else the session the id belongs to. */
async function transcript(opts) {
	const ids = opts.rest.filter(Boolean);
	if ((opts.path === undefined ? 0 : 1) + ids.length !== 1) throw new Error(`${opts.command} takes one transcript: --path <the path of a result> (no scan) or one session id`);
	let path = opts.path;
	if (path === undefined) {
		const [id] = ids;
		const all = await scan(opts.platforms, opts.roots, opts.workers);
		const exact = all.filter((item) => item.id === id);
		const found = exact.length > 0 ? exact : all.filter((item) => item.id.startsWith(id));
		if (found.length === 0) throw new Error(`no session ${id}; look for it with list or find first`);
		if (found.length > 1) {
			const names = found.map((item) => `${item.platform}:${item.id}`).sort().slice(0, 10);
			throw new Error(`${id} fits ${found.length} sessions: ${names.join(", ")}${found.length > 10 ? ", ..." : ""}. Give the whole id or --platform`);
		}
		path = found[0].path;
	}
	if (!path.endsWith(".jsonl")) throw new Error(`${path} is no JSON-lines transcript; use read with the session id`);
	if (!isFile(path)) throw new Error(`no file at ${path}; take the path from a current list or find`);
	return path;
}

export async function main(argv) {
	const opts = options(argv);
	if (opts.command === "tail" || opts.command === "head") return slice(await transcript(opts), opts.command, opts.maxBytes);
	const all = (await scan(opts.platforms, opts.roots, opts.workers)).sort((a, b) => time(b) - time(a));
	const counts = childCounts(all);
	const visible = () => filtered(all, opts).filter((item) => opts.subagents || item.parent_id === null);
	if (opts.command === "list") {
		const results = visible()
			.slice(0, opts.limit)
			.map((item) => annotated(item, counts));
		return { count: results.length, results };
	}
	if (opts.command === "search") {
		const queries = opts.queries.length > 0 ? opts.queries : [opts.rest.join(" ").trim()].filter(Boolean);
		if (queries.length === 0) throw new Error("search needs words or --query");
		const candidates = visible();
		const merged = new Map();
		const perQuery = queries.map((query) => {
			const matches = candidates.flatMap((item) => {
				const why = reasons(item, query);
				return why.length > 0 ? [[item, why]] : [];
			});
			const kept = matches.slice(0, opts.limit);
			for (const [item, why] of kept) if (!merged.has(keyOf(item.platform, item.id))) merged.set(keyOf(item.platform, item.id), [item, why]);
			return { query, count: kept.length, results: kept.map(([item, why]) => ({ ...annotated(item, counts), match_reasons: why })) };
		});
		const results = [...merged.values()].slice(0, opts.limit).map(([item, why]) => ({ ...annotated(item, counts), match_reasons: why }));
		return { count: results.length, queries: perQuery, results };
	}
	const wanted = opts.rest.filter(Boolean);
	if (wanted.length === 0) throw new Error("read needs at least one session id");
	const results = [];
	for (const item of all) {
		if (!wanted.some((id) => item.id === id || item.id.startsWith(id))) continue;
		const rows = await events(item);
		const [first, last] = promptEdges(item, rows);
		const children = all.filter((child) => child.platform === item.platform && child.parent_id === item.id).sort((a, b) => time(a) - time(b));
		results.push({
			session: { ...annotated(item, counts), first_user_message: first.slice(0, 300), last_user_message: last.slice(0, 300) },
			prompts: { first_user_message: first, last_user_message: last },
			events: rows,
			subagents: children.map((child) => annotated(child, counts)),
			detail_hint: hint(item),
		});
	}
	return { count: results.length, results };
}

/** A piece of a transcript has one event per line, so that it stays about as long as the bytes that were asked for. */
function printed(result) {
	if (!result.range) return JSON.stringify(result, null, 2);
	const { events, ...head } = result;
	const list = events.length > 0 ? `[\n${events.map((event) => JSON.stringify(event)).join(",\n")}\n]` : "[]";
	return `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "events": ${list}\n}`;
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
	const argv = process.argv.slice(2);
	if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
		console.log(usage);
		process.exit(0);
	}
	main(argv).then(
		(result) => process.stdout.write(`${printed(result)}\n`),
		(error) => {
			process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
			process.exit(2);
		},
	);
}
