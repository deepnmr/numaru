// The stores with the most history: Codex, Claude, the pi family (with numaru and mitdol) and OpenCode.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { glob } from "./glob.mjs";
import {
	asMap,
	contentText,
	eachFile,
	envPath,
	existing,
	fileTime,
	firstLine,
	fromMillis,
	fromSeconds,
	home,
	int,
	lineFiles,
	lineSession,
	nickRole,
	parseJson,
	readJson,
	recent,
	session,
	spawnInfo,
	stem,
	stemId,
	str,
} from "./common.mjs";
import { cellInt, cellNumber, cellText, reading } from "./sqlite.mjs";

const THREADS = "SELECT id, rollout_path, cwd, created_at, updated_at, model_provider, model, first_user_message, tokens_used, source, agent_nickname, agent_role FROM threads";
const OLD_THREADS = "SELECT id, rollout_path, cwd, created_at, updated_at, model_provider, model, first_user_message, tokens_used FROM threads";

export async function codex(extra, workers) {
	const roots = existing([envPath("CODEX_HOME"), join(home(), ".codex"), ...extra]);
	const databases = roots.flatMap((root) => glob(root, "state_*.sqlite"));
	const rollouts = roots.flatMap((root) => [...glob(join(root, "sessions"), "**/rollout-*.jsonl"), ...glob(join(root, "archived_sessions"), "rollout-*.jsonl")]);
	const fromDb = await eachFile(databases, workers, codexDatabase);
	return [...fromDb, ...(await lineFiles(recent(rollouts), workers, "codex", (path) => stemId(path, "rollout-")))];
}
async function codexDatabase(path) {
	const [links, threads] = (await reading(path, (query) => [query("SELECT child_thread_id, parent_thread_id FROM thread_spawn_edges") ?? [], query(THREADS) ?? query(OLD_THREADS) ?? []])) ?? [[], []];
	const edges = new Map();
	for (const row of links) {
		const [child, parent] = [cellText(row, 0), cellText(row, 1)];
		if (child && parent) edges.set(child, parent);
	}
	return threads.map((row) => {
		const id = String(row[0]);
		const [sourceParent, sourceAgent] = spawnInfo(cellText(row, 9));
		return session("codex", id, String(row[1] || path), {
			cwd: cellText(row, 2),
			created: fromSeconds(cellNumber(row, 3)),
			updated: fromSeconds(cellNumber(row, 4)),
			provider: cellText(row, 5),
			model: cellText(row, 6),
			first: cellText(row, 7) || "",
			usage: { total_tokens: cellNumber(row, 8) ?? null },
			parent: edges.get(id) || sourceParent,
			agent: nickRole(cellText(row, 10), cellText(row, 11)) || sourceAgent,
		});
	});
}

export async function claude(extra, workers) {
	const appdata = envPath("APPDATA");
	const roots = existing([join(home(), ".claude"), appdata && join(appdata, "Claude"), ...extra]);
	const mains = roots.flatMap((root) => [...glob(join(root, "transcripts"), "*.jsonl"), ...glob(join(root, "projects"), "*/*.jsonl"), ...glob(join(root, "pre-compact-session-histories"), "*.jsonl")]);
	const children = roots.flatMap((root) => glob(join(root, "projects"), "*/*/subagents/**/agent-*.jsonl"));
	return [...(await lineFiles(recent(mains), workers, "claude", stem)), ...(await eachFile(recent(children), workers, claudeChild))];
}
/** A Claude helper: its own id is the file name, its parent the folder above subagents/, never the sessionId inside. */
async function claudeChild(path) {
	const parts = path.split(sep);
	const at = parts.lastIndexOf("subagents");
	if (at < 1) return undefined;
	const meta = asMap(readJson(join(dirname(path), `${stem(path)}.meta.json`))) ?? {};
	const first = (await firstLine(path)) ?? {};
	const prompt = [str(meta.description) || "", contentText(asMap(first.message)?.content)].filter(Boolean).join("\n");
	const created = str(first.timestamp) || fileTime(path);
	return session("claude", stem(path).replace(/^agent-/, ""), path, {
		cwd: str(first.cwd),
		created,
		updated: fileTime(path) || created,
		first: prompt,
		parent: parts[at - 1],
		agent: str(meta.agentType),
		last: prompt,
	});
}

/** Products that write the session format of pi: their home folders and the app name under XDG_DATA_HOME. */
const PI_FAMILY = {
	senpi: { homes: [".kbsi", ".omo", ".senpi", ".pi"], xdg: "senpi" },
	"oh-my-pi": { homes: [".omp"], xdg: "omp" },
	"gajae-code": { homes: [".gjc"], xdg: "gjc" },
	mitdol: { homes: [".mitdol"], xdg: "mitdol" },
};
const subfolders = (dir, tail = []) => {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => join(dir, entry.name, ...tail))
			.sort();
	} catch {
		return [];
	}
};
function piRoots({ homes, xdg }, extra) {
	const roots = homes.flatMap((name) => [join(home(), name, "agent"), ...subfolders(join(home(), name, "profiles"), ["agent"])]);
	const data = envPath("XDG_DATA_HOME");
	if (data) roots.push(join(data, xdg), ...subfolders(join(data, xdg, "profiles")));
	return existing([...roots, ...extra]);
}
const piSessions = (platform, roots, workers) =>
	lineFiles(
		recent(roots.flatMap((root) => glob(join(root, "sessions"), "**/*.jsonl"))),
		workers,
		platform,
		(path) => stemId(path, "_"),
	);
export const piFamily = Object.fromEntries(Object.entries(PI_FAMILY).map(([platform, spec]) => [platform, (extra, workers) => piSessions(platform, piRoots(spec, extra), workers)]));

/** numaru keeps sessions like pi, and the sessions of its workers (graph nodes, team members) next to a record.json. */
export async function numaru(extra, workers) {
	const base = envPath("NUMARU_HOME") ?? join(home(), ".numaru");
	const mains = await piSessions("numaru", existing([join(base, "agent"), ...extra]), workers);
	const folders = existing([join(base, "workers"), ...extra.map((root) => join(root, "workers"))]).flatMap((dir) => subfolders(dir));
	const helpers = await eachFile(folders, workers, numaruWorker);
	// A helper row names the transcript of the session that started it, so reading that one is a single call.
	const byId = new Map(mains.map((main) => [main.id, main.path]));
	for (const helper of helpers) if (helper.parent_id) helper.links = [{ platform: "numaru", id: helper.parent_id, path: byId.get(helper.parent_id) ?? null }];
	return [...mains, ...helpers];
}
async function numaruWorker(folder) {
	const record = asMap(readJson(join(folder, "record.json")));
	const files = recent(glob(join(folder, "session"), "*.jsonl"));
	if (!record || files.length === 0) return undefined;
	const found = await lineSession("numaru", files[0], basename(folder));
	const task = [str(record.title) || "", str(record.prompt) || ""].filter(Boolean).join("\n");
	return {
		...found,
		id: str(record.id) || basename(folder),
		cwd: found.cwd ?? str(record.cwd) ?? null,
		// Records from before 2026.12.29-12 do not name the session that started the worker, only its run.
		parent_id: str(record.session) || str(record.owner) || null,
		owner: str(record.owner),
		agent: str(record.agent) || str(record.category) || null,
		first_user_message: task || found.first_user_message,
	};
}

const OPENCODE_DB_LIMIT = 50000;
const SESSION_SQL = `select id, title, directory, time_created, time_updated, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, model, parent_id, agent from session where time_archived is null order by time_updated desc limit ${OPENCODE_DB_LIMIT}`;
const OLD_SESSION_SQL = "select id, title, directory, time_created, time_updated, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, model from session where time_archived is null order by time_updated desc limit 2000";

/** OpenCode: its own database first, then its CLI, and only then (or with --root) the message and part files. */
export async function opencode(extra, workers) {
	if (extra.length === 0) {
		const fromDb = await opencodeDatabase();
		if (fromDb.length > 0) return fromDb;
		const fromCli = opencodeCli();
		if (fromCli.length > 0) return fromCli;
	}
	const appdata = envPath("APPDATA");
	const roots = existing([envPath("OPENCODE_HOME"), join(home(), ".opencode"), join(home(), ".local", "share", "opencode"), appdata && join(appdata, "opencode"), ...extra]);
	const messageDirs = roots.flatMap((root) => glob(join(root, "messages"), "ses_*").map((dir) => [root, dir]));
	return [...(await eachFile(messageDirs, workers, ([root, dir]) => opencodeFiles(root, dir))), ...opencodeInfoFiles(roots)];
}
function opencodeText(args) {
	try {
		return execFileSync("opencode", args, { encoding: "utf8", timeout: 8000, stdio: ["ignore", "pipe", "ignore"] });
	} catch {
		return undefined;
	}
}
async function opencodeDatabase() {
	const named = opencodeText(["db", "path"])?.trim();
	const appdata = envPath("APPDATA");
	const path = existing([named, join(home(), ".local", "share", "opencode", "opencode.db"), appdata && join(appdata, "opencode", "opencode.db")])[0];
	if (!path) return [];
	const found = (await reading(path, (query) => query(SESSION_SQL) ?? query(OLD_SESSION_SQL))) ?? [];
	return found.map((row) => {
		const id = cellText(row, 0) || "";
		const model = asMap(parseJson(cellText(row, 11) || ""));
		const usage = {};
		for (const [index, key] of [
			[5, "cost_total"],
			[6, "input"],
			[7, "output"],
			[8, "reasoning"],
			[9, "cacheRead"],
			[10, "cacheWrite"],
		]) {
			const value = cellNumber(row, index);
			if (value !== undefined) usage[key] = value;
		}
		return session("opencode", id, `opencode://${id}`, {
			cwd: cellText(row, 2),
			created: fromMillis(cellInt(row, 3)),
			updated: fromMillis(cellInt(row, 4)),
			provider: str(model?.providerID),
			model: str(model?.id),
			first: cellText(row, 1) || "",
			usage,
			parent: cellText(row, 12),
			agent: cellText(row, 13),
		});
	});
}
function opencodeCli() {
	const data = parseJson(opencodeText(["session", "list", "--format", "json", "--max-count", "100"]) ?? "");
	if (!Array.isArray(data)) return [];
	return data.filter((item) => asMap(item)).map((item) => {
		const usage = {};
		if (typeof item.cost === "number") usage.cost_total = item.cost;
		const tokens = asMap(item.tokens);
		for (const key of ["input", "output", "reasoning", "cacheRead", "cacheWrite"]) if (typeof tokens?.[key] === "number") usage[key] = tokens[key];
		const id = str(item.id) || "";
		return session("opencode", id, `opencode://${id}`, { cwd: str(item.directory), created: fromMillis(int(item.created)), updated: fromMillis(int(item.updated)), first: str(item.title) || "", usage });
	});
}
function opencodeFiles(root, dir) {
	const messages = glob(dir, "*.json").sort((a, b) => basename(a).localeCompare(basename(b)));
	const head = messages.length > 0 ? asMap(readJson(messages[0])) : undefined;
	if (!head) return undefined;
	const id = str(head.sessionID) || basename(dir);
	const stamps = messages.map((path) => int(asMap(asMap(readJson(path))?.time)?.created)).filter((value) => value !== undefined);
	let first = "";
	let last = "";
	for (const path of messages) {
		const message = asMap(readJson(path));
		if (message?.role !== "user") continue;
		for (const part of glob(join(root, "parts", str(message.id) || ""), "*.json")) {
			const data = asMap(readJson(part));
			const text = data?.sessionID === id ? str(data.text) : undefined;
			if (text) {
				first ||= text;
				last = text;
			}
		}
	}
	return session("opencode", id, dir, {
		cwd: str(asMap(head.path)?.cwd),
		created: stamps.length > 0 ? fromMillis(Math.min(...stamps)) : undefined,
		updated: stamps.length > 0 ? fromMillis(Math.max(...stamps)) : undefined,
		provider: str(asMap(head.model)?.providerID),
		model: str(asMap(head.model)?.modelID),
		first,
		usage: { message_count: messages.length },
		last,
	});
}
function opencodeInfoFiles(roots) {
	return roots.flatMap((root) =>
		glob(join(root, "storage", "session"), "*/ses_*.json").flatMap((path) => {
			const info = asMap(readJson(path));
			if (!info) return [];
			const time = asMap(info.time) ?? {};
			return [session("opencode", str(info.id) || stem(path), path, { cwd: str(info.directory), created: fromMillis(int(time.created)), updated: fromMillis(int(time.updated)), first: str(info.title) || "", parent: str(info.parentID), agent: str(info.agent) })];
		}),
	);
}
