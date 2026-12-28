// The smaller stores: one transcript per file, VS Code extension task folders, SQLite databases, Aside and Kiro.
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { glob } from "./glob.mjs";
import {
	addUsage,
	asMap,
	contentText,
	eachFile,
	envPath,
	existing,
	fileTime,
	fromMillis,
	fromSeconds,
	home,
	int,
	isMap,
	jsonLines,
	lineFiles,
	num,
	parseJson,
	readJson,
	recent,
	rootsOf,
	session,
	stem,
	str,
} from "./common.mjs";
import { bytesText, cellBytes, cellInt, cellNumber, cellText, rows } from "./sqlite.mjs";

const maps = (value) => (Array.isArray(value) ? value.filter(isMap) : []);
/** Message content that may itself be JSON text. */
const contentOf = (value) => contentText(typeof value === "string" ? parseJson(value) : value) || (typeof value === "string" ? value : "");
function edges(messages, roles = ["user"]) {
	let first = "";
	let last = "";
	for (const message of messages) {
		if (!roles.includes(str(message.role)) && !roles.includes(str(message.type))) continue;
		const prompt = contentOf(message.content);
		if (prompt) {
			first ||= prompt;
			last = prompt;
		}
	}
	return [first, last];
}
const vscode = (extension) => {
	const appdata = envPath("APPDATA");
	return [join(home(), "Library", "Application Support", "Code", "User", "globalStorage", extension), join(home(), ".config", "Code", "User", "globalStorage", extension), appdata && join(appdata, "Code", "User", "globalStorage", extension)];
};
const isFolder = (path) => {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
};
const under = (roots, pattern) => roots.flatMap((root) => glob(root, pattern));

export const openclaw = async (extra, workers) => {
	const roots = rootsOf([join(home(), ".openclaw")], extra, [".openclaw"]);
	const paths = ["agents/*/sessions/*.jsonl", "sessions/*.jsonl", "session-backups/*/*.jsonl", "session-backups/*/sessions/*.jsonl"].flatMap((pattern) => under(roots, pattern));
	return lineFiles(recent(paths), workers, "openclaw", stem);
};

export const droid = (extra, workers) => eachFile(recent(under(rootsOf([join(home(), ".factory")], extra, [".factory"]), "sessions/*/*.jsonl")), workers, droidSession);
async function droidSession(path) {
	const settings = asMap(readJson(path.replace(/\.jsonl$/, ".settings.json"))) ?? {};
	const seen = { id: stem(path), prompts: [], last: "" };
	for await (const row of jsonLines(path)) {
		const stamp = str(row.timestamp);
		seen.created ??= stamp;
		seen.updated = stamp ?? seen.updated;
		if (row.type === "session_start") {
			seen.id = str(row.id) || seen.id;
			seen.cwd ??= str(row.cwd);
		}
		const message = asMap(row.message) ?? {};
		if (message.role !== "user") continue;
		const prompt = withoutReminders(message.content);
		if (prompt) {
			seen.first ??= prompt;
			seen.last = prompt;
			seen.prompts.push(prompt);
		}
	}
	const usage = Object.fromEntries(Object.entries(asMap(settings.tokenUsage) ?? {}).filter(([, value]) => num(value) !== undefined));
	const touched = fileTime(path);
	return session("droid", seen.id, path, { ...seen, created: seen.created ?? touched, updated: seen.updated ?? seen.created ?? touched, model: str(settings.model), usage });
}
/** Droid puts reminders of the system into the user turn; they are not what the user wrote. */
function withoutReminders(value) {
	if (!Array.isArray(value)) return contentOf(value);
	return value
		.filter(isMap)
		.map((part) => str(part.text) || str(part.content) || "")
		.filter((text) => text && !text.startsWith("<system-reminder>"))
		.join("\n");
}

export const amp = (extra, workers) =>
	eachFile(recent(under(rootsOf([join(home(), ".local", "share", "amp")], extra, ["amp", ".local/share/amp"]), "threads/T-*.json")), workers, (path) => {
		const data = asMap(readJson(path));
		if (!data) return undefined;
		const messages = maps(data.messages);
		const [first, last] = edges(messages);
		const initial = asMap(asMap(data.env)?.initial) ?? {};
		const tree = Array.isArray(initial.trees) ? asMap(initial.trees[0]) : undefined;
		const tag = Array.isArray(initial.tags) ? initial.tags.find((item) => typeof item === "string" && item.startsWith("model:")) : undefined;
		return session("amp", str(data.id) || stem(path), path, {
			cwd: fileUriPath(str(tree?.uri)),
			created: fromMillis(int(data.created)) || fileTime(path),
			updated: fileTime(path),
			model: tag?.slice("model:".length),
			first,
			usage: { message_count: messages.length },
			last,
		});
	});
/** A file: URI as a local path; Windows drives lose the leading slash and other hosts become UNC paths. */
export function fileUriPath(value) {
	if (value === undefined) return undefined;
	let url;
	try {
		url = new URL(value);
	} catch {
		return value;
	}
	if (url.protocol !== "file:") return value;
	const path = decodeURIComponent(url.pathname);
	if (url.host && url.host !== "localhost") return `//${url.host}${path}`;
	return /^\/[A-Za-z]:/.test(path) ? path.slice(1) : path;
}

export const gemini = (extra, workers) =>
	eachFile(recent(under(rootsOf([join(home(), ".gemini")], extra, [".gemini"]), "tmp/*/chats/*.json")), workers, (path) => {
		const data = asMap(readJson(path));
		if (!data) return undefined;
		const messages = maps(data.messages);
		const [first, last] = edges(messages);
		return session("gemini", str(data.sessionId) || stem(path), path, { cwd: str(data.projectHash), created: str(data.startTime) || fileTime(path), updated: str(data.lastUpdated) || fileTime(path), provider: "google", first, usage: { message_count: messages.length }, last });
	});

export const kimi = (extra, workers) =>
	eachFile(recent(under(rootsOf([join(home(), ".kimi")], extra, [".kimi"]), "sessions/*/*/wire.jsonl")), workers, async (path) => {
		const seen = { prompts: [], last: "" };
		for await (const row of jsonLines(path)) {
			const stamp = fromSeconds(num(row.timestamp));
			seen.created ??= stamp;
			seen.updated = stamp ?? seen.updated;
			const prompt = row.type === "TurnBegin" ? str(asMap(row.payload)?.user_input) : undefined;
			if (prompt) {
				seen.first ??= prompt;
				seen.last = prompt;
				seen.prompts.push(prompt);
			}
		}
		return session("kimi", basename(dirname(path)), path, { ...seen, created: seen.created ?? fileTime(path), updated: seen.updated ?? fileTime(path), provider: "moonshot" });
	});

export const qwen = (extra, workers) => lineFiles(recent(under(rootsOf([join(home(), ".qwen")], extra, [".qwen"]), "projects/*/chats/*.jsonl")), workers, "qwen", stem);

/** Stores that keep a list of messages in one JSON file per conversation, named by the folder it is in. */
const messageFile = (platform, roles) => (path) => {
	const messages = maps(readJson(path));
	if (messages.length === 0) return undefined;
	const [first, last] = edges(messages, roles);
	return session(platform, basename(dirname(path)), path, { created: fileTime(path), updated: fileTime(path), first, usage: { message_count: messages.length }, last });
};
export const codebuff = (extra, workers) => {
	const defaults = ["manicode", "manicode-dev", "manicode-staging", "codebuff"].map((name) => join(home(), ".config", name));
	return eachFile(recent(under(rootsOf(defaults, extra, ["manicode", "codebuff"]), "projects/*/chats/*/chat-messages.json")), workers, messageFile("codebuff", ["user", "human"]));
};
const taskFolders = (platform, extension) => (extra, workers) => eachFile(recent(under(rootsOf(vscode(extension), extra, [extension]), "tasks/*/api_conversation_history.json")), workers, messageFile(platform, ["user"]));
export const rooCode = taskFolders("roo-code", "rooveterinaryinc.roo-cline");
export const kiloCode = taskFolders("kilo-code", "kilocode.kilo-code");
export const cline = taskFolders("cline", "saoudrizwan.claude-dev");

/** Aider writes one history file per project; only two levels below a few roots are searched. */
export const aider = (extra, workers) => {
	const roots = rootsOf([join(home(), "local-workspaces"), join(home(), "indent")], extra, ["local-workspaces"]);
	const name = ".aider.chat.history.md";
	const paths = roots.flatMap((root) => [name, `*/${name}`, `*/*/${name}`].flatMap((pattern) => glob(root, pattern)));
	return eachFile(recent(paths), workers, (path) => {
		let text;
		try {
			text = readFileSync(path, "utf8");
		} catch {
			return [];
		}
		return text
			.split("# aider chat started at ")
			.filter((block) => block.trim())
			.map((block) => {
				const cut = block.indexOf("\n");
				const stamp = (cut < 0 ? block : block.slice(0, cut)).trim();
				const body = cut < 0 ? "" : block.slice(cut + 1);
				const prompt = (body.split(/\r?\n/).find((line) => line.startsWith("#### ")) ?? "").slice(5).trim();
				return session("aider", `${basename(dirname(path))}-${stamp.replaceAll(":", "-").replaceAll(" ", "-")}`, path, { cwd: dirname(path), created: stamp, updated: fileTime(path), first: prompt, last: prompt });
			});
	});
};

export const kodu = (extra, workers) => {
	const extension = "kodu-ai.claude-dev-experimental";
	const paths = existing(rootsOf(vscode(extension), extra, [extension]).map((root) => join(root, "db", "Azad.db")));
	return eachFile(recent(paths), workers, async (path) => {
		const tasks = await rows(path, "select id, name, dir_absolute_path, created_at, updated_at, tokens_in, tokens_out, cache_reads, cache_writes, cost from tasks");
		if (!tasks) return [];
		const found = [];
		for (const row of tasks) {
			const id = cellText(row, 0) || "";
			const messages = (await rows(path, "select role, content, model_id from messages where task_id = ? order by started_at", id)) ?? [];
			let [first, last, model] = ["", "", undefined];
			for (const message of messages) {
				model ??= cellText(message, 2);
				if (cellText(message, 0) !== "user") continue;
				const prompt = contentOf(cellText(message, 1));
				first ||= prompt;
				last = prompt;
			}
			const usage = {};
			for (const [index, key] of [
				[5, "input"],
				[6, "output"],
				[7, "cacheRead"],
				[8, "cacheWrite"],
				[9, "cost_total"],
			])
				if (cellNumber(row, index) !== undefined) usage[key] = cellNumber(row, index);
			found.push(session("kodu", id, path, { cwd: cellText(row, 2), created: fromMillis(cellInt(row, 3)), updated: fromMillis(cellInt(row, 4)) || fileTime(path), model, first, usage, last }));
		}
		return found;
	});
};

export const cursorCli = (extra, workers) =>
	eachFile(recent(under(rootsOf([join(home(), ".cursor")], extra, [".cursor"]), "chats/*/*/store.db")), workers, async (path) => {
		const blobs = await rows(path, "select data from blobs");
		if (!blobs) return undefined;
		let [first, last] = ["", ""];
		for (const row of blobs) {
			const data = asMap(parseJson(bytesText(cellBytes(row, 0)) ?? ""));
			if (data?.role !== "user") continue;
			const prompt = cursorPrompt(contentOf(data.content));
			if (prompt) {
				first ||= prompt;
				last = prompt;
			}
		}
		if (!first) return undefined;
		return session("cursor-cli", basename(dirname(path)), path, { created: fileTime(path), updated: fileTime(path), provider: "cursor", first, usage: { blob_count: blobs.length }, last });
	});
/** Cursor wraps the request in <user_query>; a turn that is only <user_info> context carries no request. */
function cursorPrompt(value) {
	const start = value.indexOf("<user_query>");
	const end = value.indexOf("</user_query>");
	if (start >= 0 && end > start) return value.slice(start + "<user_query>".length, end).trim();
	return value.trimStart().startsWith("<user_info>") ? "" : value.trim();
}

function messageContent(message) {
	for (const key of ["content", "parts", "text"]) {
		const result = contentOf(message[key]);
		if (result) return result;
	}
	return "";
}
const firstText = (messages, keys) => {
	for (const message of messages) for (const key of keys) if (str(message[key])) return str(message[key]);
	return undefined;
};
/** Rows of (session, role, data, time) grouped into one session each; a session without a user prompt is left out. */
function grouped(platform, path, table) {
	const sessions = new Map();
	for (const row of table) {
		const id = cellText(row, 0);
		if (id === undefined) continue;
		const raw = asMap(parseJson(cellText(row, 2) ?? "\u0000"));
		const message = raw ? { ...raw, role: "role" in raw ? raw.role : cellText(row, 1) || "" } : { role: cellText(row, 1) || "", content: cellText(row, 2) || "" };
		if (!sessions.has(id)) {
			const stamp = cellInt(row, 3);
			const at = stamp !== undefined ? (stamp > 10_000_000_000 ? fromMillis(stamp) : undefined) : cellText(row, 3);
			sessions.set(id, { messages: [], created: at || fileTime(path) || "" });
		}
		sessions.get(id).messages.push(message);
	}
	return [...sessions].flatMap(([id, { messages, created }]) => {
		let [first, last] = ["", ""];
		for (const message of messages) {
			if (str(message.role) !== "user") continue;
			const prompt = messageContent(message);
			if (prompt) {
				first ||= prompt;
				last = prompt;
			}
		}
		if (!first) return [];
		return [session(platform, id, path, { created: created || fileTime(path), updated: fileTime(path), provider: firstText(messages, ["providerID", "provider_id", "provider"]), model: firstText(messages, ["modelID", "model_id", "model"]), first, usage: { message_count: messages.length }, last })];
	});
}
const messageTable = (platform, defaults, file, sql) => (extra, workers) =>
	eachFile(recent(existing([...defaults(), ...extra.map((root) => join(root, file))])), workers, async (path) => {
		const found = await rows(path, sql);
		return found ? grouped(platform, path, found) : [];
	});
export const kiloCli = messageTable("kilo-cli", () => [join(home(), ".local", "share", "kilo", "kilo.db")], "kilo.db", "select session_id, role, data, created_at from message order by created_at");
export const hermes = messageTable("hermes", () => [join(home(), ".hermes", "state.db")], "state.db", "select session_id, role, data, created_at from messages order by created_at");
export const goose = messageTable(
	"goose",
	() => [join(home(), ".local", "share", "goose", "sessions", "sessions.db"), join(home(), "Library", "Application Support", "goose", "sessions", "sessions.db")],
	"sessions.db",
	"select session_id, role, data, created_at from messages order by created_at",
);
export const crush = messageTable("crush", () => [join(home(), ".local", "share", "crush", "crush.db")], "crush.db", "select session_id, role, parts, created_at from messages order by created_at");

export const zed = (extra, workers) =>
	eachFile(recent(existing([join(home(), "Library", "Application Support", "Zed", "threads", "threads.db"), ...extra.map((root) => join(root, "threads.db"))])), workers, async (path) => {
		const found = (await rows(path, "select id, data_type, data, updated_at from threads")) ?? [];
		return found.flatMap((row) => {
			if (cellText(row, 1) !== "json") return [];
			const data = asMap(parseJson(bytesText(cellBytes(row, 2)) ?? ""));
			const list = ["messages", "turns", "entries"].map((key) => data?.[key]).find(Array.isArray);
			const messages = maps(list);
			let [first, last] = ["", ""];
			for (const message of messages) {
				if (str(message.role) !== "user") continue;
				const prompt = messageContent(message);
				if (prompt) {
					first ||= prompt;
					last = prompt;
				}
			}
			if (!first) return [];
			const at = cellText(row, 3) || fileTime(path);
			return [session("zed", cellText(row, 0) || stem(path), path, { created: at, updated: at, provider: "zed.dev", model: str(asMap(data?.model)?.model), first, usage: { message_count: messages.length }, last })];
		});
	});

/** Aside keeps users under u/<n>/; sessions/<date>_<id>/messages.jsonl, with titles and parents in state.db. agents/*\/sessions is a mirror and stays out. */
export async function aside(extra, workers) {
	const roots = rootsOf([join(home(), ".aside")], extra, [".aside"]);
	const users = roots.flatMap((root) => {
		const found = glob(join(root, "u"), "*").filter(isFolder);
		if (found.length > 0) return found;
		return glob(root, "sessions").length > 0 ? [root] : [];
	});
	const sessions = [];
	for (const user of users) {
		const index = new Map();
		for (const row of (await rows(join(user, "state.db"), "select id, parent_id, title, cwd, model, created_at, updated_at from sessions")) ?? []) {
			const id = cellText(row, 0);
			if (id === undefined) continue;
			const model = asMap(parseJson(cellText(row, 4) ?? ""));
			index.set(id, { parent: cellText(row, 1), title: cellText(row, 2), cwd: cellText(row, 3), provider: str(model?.provider), model: str(model?.modelId) || str(model?.model), created: fromSeconds(cellNumber(row, 5)), updated: fromSeconds(cellNumber(row, 6)) });
		}
		sessions.push(...(await eachFile(recent(glob(join(user, "sessions"), "*/messages.jsonl")), workers, (path) => asideSession(path, index))));
	}
	return sessions;
}
async function asideSession(path, index) {
	const folder = basename(dirname(path));
	const id = folder.includes("_") ? folder.slice(folder.indexOf("_") + 1) : folder;
	const known = index.get(id);
	const seen = { prompts: [], usage: {}, last: "" };
	for await (const row of jsonLines(path)) {
		const moment = num(row.timestamp) !== undefined ? fromMillis(Math.trunc(row.timestamp)) : undefined;
		seen.created ??= moment;
		seen.updated = moment ?? seen.updated;
		if (row.role === "user") {
			const prompt = contentText(row.content);
			if (prompt) {
				seen.first ??= prompt;
				seen.last = prompt;
				seen.prompts.push(prompt);
			}
		} else if (row.role === "assistant") {
			seen.provider ??= str(row.provider);
			seen.model ??= str(row.model);
			addUsage(seen.usage, asMap(row.usage));
		}
	}
	return session("aside", id, path, {
		...seen,
		cwd: known?.cwd,
		created: known?.created || seen.created || fileTime(path),
		updated: known?.updated || seen.updated || seen.created || fileTime(path),
		provider: known?.provider || seen.provider,
		model: known?.model || seen.model,
		parent: known?.parent,
		agent: known?.parent ? known.title : undefined,
	});
}

/** Kiro keeps metadata in <id>.json and the prompts in the <id>.jsonl beside it; without a prompt there is no session. */
export const kiro = (extra, workers) =>
	eachFile(recent(under(rootsOf([join(home(), ".kiro")], extra, [".kiro", "kiro"]), "sessions/cli/*.json")), workers, async (path) => {
		const data = asMap(readJson(path));
		if (!data) return undefined;
		const state = asMap(data.session_state) ?? {};
		const turns = asMap(state.conversation_metadata)?.user_turn_metadatas;
		let [first, last, created] = ["", "", undefined];
		for await (const row of jsonLines(path.replace(/\.json$/, ".jsonl"))) {
			if (row.kind !== "Prompt") continue;
			const body = asMap(row.data) ?? {};
			const prompt = kiroText(body.content);
			if (prompt) {
				first ||= prompt;
				last = prompt;
			}
			const stamp = num(asMap(body.meta)?.timestamp);
			if (created === undefined && stamp !== undefined) created = fromSeconds(stamp);
		}
		if (!first) return undefined;
		return session("kiro", str(data.session_id) || str(data.sessionId) || stem(path), path, {
			cwd: str(data.cwd),
			created: created || fileTime(path),
			updated: fileTime(path),
			provider: "amazon-bedrock",
			model: str(asMap(asMap(state.rts_model_state)?.model_info)?.model_id),
			first,
			usage: Array.isArray(turns) ? { turn_count: turns.length } : {},
			last,
		});
	});
function kiroText(value) {
	if (!Array.isArray(value)) return str(value) || "";
	return value
		.filter(isMap)
		.filter((part) => str(part.kind) === undefined || part.kind === "text")
		.map((part) => str(part.data) || str(part.text) || str(part.content) || "")
		.filter(Boolean)
		.join("\n");
}
