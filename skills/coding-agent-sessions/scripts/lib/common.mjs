// Shared pieces of the session finder: reading JSON and JSON lines, time stamps, the record of one session,
// bounded work in parallel and the choice of files to open.
import { createReadStream, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

/** Files of one platform that are opened at most, the most recently changed first. */
export const FILE_CAP = 2000;

export const isMap = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
export const asMap = (value) => (isMap(value) ? value : undefined);
export const str = (value) => (typeof value === "string" ? value : undefined);
export const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
export const int = (value) => (Number.isInteger(value) ? value : undefined);
export const home = () => homedir();

export function parseJson(text) {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
export function readJson(path) {
	try {
		return parseJson(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}
export async function* jsonLines(path) {
	let stream;
	try {
		stream = createReadStream(path, { encoding: "utf8" });
		for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
			const value = parseJson(line);
			if (isMap(value)) yield value;
		}
	} catch {
		// unreadable or vanished while reading: what was read stays
	} finally {
		stream?.destroy();
	}
}
export async function allLines(path) {
	const found = [];
	for await (const row of jsonLines(path)) found.push(row);
	return found;
}
export async function firstLine(path) {
	for await (const row of jsonLines(path)) return row;
	return undefined;
}

const iso = (ms) => {
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};
export const fromSeconds = (value) => (num(value) === undefined ? undefined : iso(value * 1000));
export const fromMillis = (value) => (num(value) === undefined ? undefined : iso(value));
export function mtime(path) {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return 0;
	}
}
export function fileTime(path) {
	try {
		return iso(statSync(path).mtimeMs);
	} catch {
		return undefined;
	}
}
export function instant(value) {
	if (typeof value !== "string" || value.trim() === "") return undefined;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? undefined : ms;
}

/** Start (or with end, the exclusive end) of a date given as YYYY, YYYY-MM, YYYY-MM-DD, today, yesterday or Nd, in UTC. */
export function dateBound(value, end = false) {
	if (value === undefined) return undefined;
	const text = value.trim().toLowerCase();
	const now = new Date();
	const midnight = (days) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days);
	let start;
	let next;
	const days = /^(\d+)d$/.exec(text);
	if (text === "today" || text === "yesterday" || days) {
		start = midnight(text === "today" ? 0 : text === "yesterday" ? 1 : Number(days[1]));
		if (Number.isNaN(start)) throw new Error(`no such date: ${value}`);
		next = start + 86_400_000;
	} else {
		const parts = /^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(text);
		if (!parts) throw new Error(`not a date: ${value} (YYYY, YYYY-MM, YYYY-MM-DD, today, yesterday or 7d)`);
		const [year, month, day] = [Number(parts[1]), Number(parts[2] ?? 1), Number(parts[3] ?? 1)];
		start = Date.UTC(year, month - 1, day);
		// Date.UTC carries a 13th month or a 31st of February over into the next one.
		if (new Date(start).getUTCMonth() !== month - 1) throw new Error(`no such date: ${value}`);
		next = parts[3] ? Date.UTC(year, month - 1, day + 1) : parts[2] ? Date.UTC(year, month, 1) : Date.UTC(year + 1, 0, 1);
	}
	return end ? next : start;
}

/** One found session. user_messages holds every prompt when the scanner read the whole transcript, for search only. */
export function session(platform, id, path, fields = {}) {
	return {
		platform,
		id,
		path,
		cwd: fields.cwd ?? null,
		created_at: fields.created ?? null,
		updated_at: fields.updated ?? null,
		provider: fields.provider ?? null,
		model: fields.model ?? null,
		first_user_message: fields.first ?? "",
		usage: fields.usage ?? {},
		parent_id: fields.parent ?? null,
		agent: fields.agent ?? null,
		owner: fields.owner,
		last_user_message: fields.last ?? "",
		user_messages: fields.prompts,
	};
}
export function publicFields(item) {
	return {
		platform: item.platform,
		id: item.id,
		path: item.path,
		cwd: item.cwd,
		created_at: item.created_at,
		updated_at: item.updated_at,
		provider: item.provider,
		model: item.model,
		first_user_message: item.first_user_message.slice(0, 300),
		last_user_message: (item.last_user_message || item.first_user_message).slice(0, 300),
		usage: item.usage,
		parent_id: item.parent_id,
		agent: item.agent,
		...(item.owner ? { owner: item.owner } : {}),
		...(item.links ? { links: item.links.map((link) => ({ ...link })) } : {}),
	};
}

export function contentText(value) {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	return value
		.filter(isMap)
		.map((part) => str(part.text) || str(part.content) || "")
		.filter(Boolean)
		.join("\n");
}
export function userText(row, message) {
	if (row.type === "user") {
		const value = contentText(row.content);
		if (value) return value;
	}
	return message.role === "user" ? contentText(message.content) : "";
}
export function addUsage(target, value) {
	if (!isMap(value)) return;
	for (const key of ["totalTokens", "total_tokens", "input", "output", "cacheRead", "cacheWrite"]) if (key in value) target[key] = value[key];
	const cost = asMap(value.cost);
	if (cost && "total" in cost) target.cost_total = cost.total;
}
export const nickRole = (nickname, role) => (nickname && role ? `${nickname} (${role})` : nickname || role || undefined);

export function spawnInfo(source) {
	const data = asMap(typeof source === "string" ? parseJson(source) : source);
	if (!data) return [undefined, undefined];
	if (typeof data.subagent === "string") return [undefined, data.subagent];
	const spawn = asMap(asMap(data.subagent)?.thread_spawn);
	if (!spawn) return [undefined, undefined];
	return [str(spawn.parent_thread_id), nickRole(str(spawn.agent_nickname), str(spawn.agent_role))];
}

export async function lineSession(platform, path, fallbackId) {
	let id = fallbackId;
	const seen = { prompts: [], usage: {}, last: "" };
	for await (const row of jsonLines(path)) {
		const stamp = str(row.timestamp);
		id = str(row.sessionId) || (row.type === "session" ? str(row.id) : undefined) || id;
		seen.cwd ??= str(row.cwd);
		seen.created ??= stamp;
		seen.updated = stamp ?? seen.updated;
		seen.provider ??= str(row.provider);
		seen.model ??= str(row.modelId) || str(row.model);
		const payload = asMap(row.payload);
		if (row.type === "session_meta" && payload) {
			id = str(payload.id) || id;
			seen.cwd ??= str(payload.cwd);
			seen.provider ??= str(payload.model_provider);
			const [parent, agent] = spawnInfo(payload.source);
			seen.parent ??= parent;
			seen.agent ??= agent || nickRole(str(payload.agent_nickname), str(payload.agent_role));
		}
		const message = asMap(row.message) || payload || {};
		seen.provider ??= str(message.provider);
		seen.model ??= str(message.model);
		const prompt = userText(row, message);
		if (prompt) {
			seen.first ??= prompt;
			seen.last = prompt;
			seen.prompts.push(prompt);
		}
		addUsage(seen.usage, asMap(message.usage) || asMap(row.usage));
	}
	const touched = fileTime(path);
	return session(platform, id, path, { ...seen, created: seen.created ?? touched, updated: seen.updated ?? seen.created ?? touched });
}

export async function pool(items, limit, work) {
	const results = new Array(items.length);
	let next = 0;
	const lane = async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await work(items[index]);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
	return results;
}
export async function eachFile(paths, workers, read) {
	return (await pool(paths, workers, read)).flat().filter(Boolean);
}
export const lineFiles = (paths, workers, platform, idOf) => eachFile(paths, workers, (path) => lineSession(platform, path, idOf(path)));

export function recent(paths) {
	return paths
		.map((path) => [path, mtime(path)])
		.sort((a, b) => b[1] - a[1])
		.slice(0, FILE_CAP)
		.map(([path]) => path);
}
/** The paths that exist, each place once: a link and what it points to are the same store. */
export function existing(paths) {
	const seen = new Set();
	return paths.filter((path) => {
		if (!path) return false;
		let real;
		try {
			real = realpathSync(path);
		} catch {
			return false;
		}
		if (seen.has(real)) return false;
		seen.add(real);
		return true;
	});
}
/** A folder named by an environment variable; an empty variable names none (so the working folder is never scanned by accident). */
export function envPath(name) {
	const value = process.env[name];
	if (!value) return undefined;
	return resolve(value.startsWith("~") ? join(homedir(), value.slice(1)) : value);
}
export function rootsOf(defaults, extra, children) {
	return existing([...defaults, ...extra.flatMap((root) => [root, ...children.map((child) => join(root, child))])]);
}
export function stemId(path, marker) {
	const name = path.split(/[\\/]/).at(-1).replace(/\.[^.]*$/, "");
	return name.split(marker).at(-1).split("_").at(-1);
}
export const stem = (path) =>
	path
		.split(/[\\/]/)
		.at(-1)
		.replace(/\.[^.]*$/, "");
