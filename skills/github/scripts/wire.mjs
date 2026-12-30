// One way to GitHub for every command: the token, limits, repeats, redirects, pages, and errors that say what to do next.
// The token stays in this process. It goes to the API and nowhere else, and is taken out of every text that is printed.
import { execFile } from "node:child_process";

const requestMs = 60_000;
const downloadMs = 600_000;
const repeats = 3;
const redirectsAllowed = 3;
const longestPause = 60_000;
const pageSize = 100;

// Strip known credentials before clipping logs or serializing errors. Do not fetch a login just to redact.
export function redact(text, tokens = []) {
	for (const value of [...tokens, process.env.GH_TOKEN, process.env.GITHUB_TOKEN]) {
		if (value) text = text.replaceAll(value, "[hidden]");
	}
	return text.replace(/(?:gh[pousr]_|github_pat_)[\w-]+/gi, "[hidden]")
		.replace(/\b(Bearer|Basic)\s+[^\s"',]+/gi, "$1 [hidden]")
		.replace(/(\b[\w-]*(?:token|password|secret|api[_-]?key)\s*[:=]\s*)[^\r\n]+/gi, "$1[hidden]")
		.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[hidden]");
}

// Redact string values before serialization: a multi-line match must never eat JSON syntax.
export function serialize(value, clean, space) {
	return JSON.stringify(value, (key, entry) => {
		if (/^(?:secret|token|access_token|authorization|password|private_key|encrypted_value|client_secret|refresh_token|api_key)$/i.test(key)) return "[hidden]";
		return typeof entry === "string" ? clean(entry) : entry;
	}, space);
}

export class GitHubError extends Error {
	constructor(kind, message, hint = "") {
		super(message);
		this.kind = kind;
		this.hint = hint;
	}
}

const run = (program, args, env) =>
	new Promise((done) => {
		execFile(program, args, { env, timeout: 20_000 }, (error, stdout, stderr) => done(error ? { failed: (stderr || error.message).trim().split("\n")[0] } : { text: stdout.trim() }));
	});

/** GH_TOKEN, then GITHUB_TOKEN, then the login of gh. Only a found token is kept, so a later login is noticed. */
export function tokenSource(env = process.env, login = () => run("gh", ["auth", "token", "--hostname", "github.com"], env)) {
	let known;
	const find = async () => {
		for (const name of ["GH_TOKEN", "GITHUB_TOKEN"]) if (env[name]) return { token: env[name], from: name };
		const asked = await login();
		if (asked.text) return { token: asked.text, from: "gh auth token" };
		throw new GitHubError("auth", `no login for GitHub${asked.failed ? ` (${asked.failed})` : ""}`, "ask the user to run `gh auth login` or to set GH_TOKEN before nmr starts; never ask for the token itself");
	};
	return {
		get: async () => (known ??= await find()),
		forget: () => {
			known = undefined;
		},
	};
}

const segment = /^[\w.-]+$/;
const siteNames = /^(?:www\.|ssh\.)?github\.com$/i;

/** owner/name out of what people write: the pair itself, an address of the site, or a git remote. */
export function parseRepo(text) {
	const given = text.trim();
	const pair = (owner, name) => {
		const bare = name?.replace(/\.git$/, "");
		return owner && bare && segment.test(owner) && segment.test(bare) && ![owner, bare].some((v) => /^\.{1,2}$/.test(v)) ? { owner, name: bare, full: `${owner}/${bare}` } : undefined;
	};
	const remote = /^[\w.-]+@([\w.-]+):([^/]+)\/([^/]+)\/?$/.exec(given);
	// A host without a dot is a name from the user's ssh settings and may stand for github.com.
	if (remote) return siteNames.test(remote[1]) || !remote[1].includes(".") ? pair(remote[2], remote[3]) : undefined;
	const plain = given.split("/");
	if (plain.length === 2 && !siteNames.test(plain[0])) return pair(plain[0], plain[1]);
	const address = URL.parse(/^[a-z+]+:\/\//i.test(given) ? given : `https://${given}`);
	return address && siteNames.test(address.hostname) ? pair(...address.pathname.split("/").filter(Boolean)) : undefined;
}

/** The address of the API. Only a server on this computer may stand in for it, or the token could be sent away by a variable. */
export function apiAddress(env = process.env) {
	const other = env.NUMARU_GITHUB_API;
	if (!other) return "https://api.github.com/";
	const address = URL.parse(other);
	if (!address || !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname)) throw new GitHubError("usage", "NUMARU_GITHUB_API may only name a server on this computer", "unset it");
	return address.href.endsWith("/") ? address.href : `${address.href}/`;
}

const asJson = (text) => {
	if (text === "") return {};
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
};

function reason(body) {
	if (typeof body === "string") return body.slice(0, 300);
	const parts = (Array.isArray(body?.errors) ? body.errors : []).map((entry) => (typeof entry === "string" ? entry : (entry.message ?? [[entry.resource, entry.field].filter(Boolean).join("."), entry.code].filter(Boolean).join(" "))));
	return [body?.message, parts.filter(Boolean).join("; ")].filter(Boolean).join(": ") || "no reason given";
}

function failure(status, body, call) {
	const why = reason(body);
	const say = (kind, hint) => new GitHubError(kind, `${call} answered ${status}: ${why}`, hint);
	if (status === 401) return say("auth", "the token is wrong or has expired; the user renews it with `gh auth login` or GH_TOKEN");
	if (status === 403) return say("forbidden", /upgrade to github/i.test(why) ? "the plan of this account does not include this; another token will not help" : "the token lacks a permission, or the repository does not allow this; `auth status` shows the scopes");
	if (status === 404) return say("not_found", "check owner/name and the number; a private repository answers the same when the token may not see it");
	if (status === 405 || status === 409) return say("conflict", "the state of the target does not allow it: not mergeable, moved on, or done before; read it again, do not repeat the call");
	if (status === 422) return say("invalid", /already[ _]exists/i.test(why) ? "it exists already" : "correct what the message names");
	if (status >= 300 && status < 400) return say("moved", "the repository has another name now; read it and use that name");
	if (status >= 500) return say("server", "GitHub had a fault");
	return say("http", "");
}

/** How long to wait before this answer may be asked for again; undefined when it is not about a limit. */
function limited(response, body, now) {
	if (response.status !== 403 && response.status !== 429) return undefined;
	const after = Number(response.headers.get("retry-after") ?? Number.NaN) * 1000;
	const reset = Number(response.headers.get("x-ratelimit-reset") ?? Number.NaN) * 1000 - now;
	// The second kind of limit is told only by its message.
	const second = /secondary rate limit|abuse detection/i.test(reason(body));
	if (Number.isFinite(after)) return after;
	if (response.headers.get("x-ratelimit-remaining") === "0" || response.status === 429) return Number.isFinite(reset) ? reset : longestPause;
	return second ? longestPause : undefined;
}

export function createGitHub({ fetch: ask = fetch, token = tokenSource(), sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now, api = apiAddress(), origin = async () => (await run("git", ["remote", "get-url", "origin"])).text } = {}) {
	const base = new URL(api);
	const inside = (address) => address.origin === base.origin && address.pathname.startsWith(base.pathname);
	/** For everything that is printed: an answer or an error can repeat the token. */
	const credentials = new Set();
	const clean = (text) => redact(text, credentials);
	const hide = async (text) => clean(text);
	const place = (path, query = {}) => {
		if (/(?:^|[\\/])(?:\.|%2e){1,2}(?:[\\/?#]|$)/i.test(path)) throw new GitHubError("usage", "invalid API path");
		const address = new URL(path.replace(/^\/+/, ""), base);
		if (!inside(address)) throw new GitHubError("usage", `this path leads out of the API: ${path}`, "write it like repos/<owner>/<name>/pulls");
		for (const [name, value] of Object.entries(query)) if (value !== undefined) address.searchParams.set(name, String(value));
		return address;
	};

	/**
	 * One call. `safe` calls change nothing and are repeated after a fault; others are sent once, because a call that
	 * broke off may have done its work. `download` follows a redirect out of the API, without the token.
	 */
	async function call(method, target, { body, accept = "application/vnd.github+json", safe = method === "GET", download = false } = {}) {
		const name = `${method} ${target.pathname}`;
		let address = target;
		let renewed = false;
		let redirects = 0;
		for (let tries = 0; ; tries++) {
			const again = tries < repeats;
			if (!inside(address)) throw new GitHubError("invalid_response", `the token is not sent to ${address.origin}`, "a link in the answer led out of the API");
			const known = await token.get();
			credentials.add(known.token);
			let response;
			let text;
			try {
				const headers = { authorization: `Bearer ${known.token}`, accept, "x-github-api-version": "2022-11-28", "user-agent": "numaru-github" };
				if (body !== undefined) headers["content-type"] = "application/json";
				response = await ask(address.href, { method, redirect: "manual", signal: AbortSignal.timeout(download ? downloadMs : requestMs), headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
				const next = response.status >= 300 && response.status < 400 ? URL.parse(response.headers.get("location") ?? "", address.href) : null;
				if (next && inside(next) && method === "GET" && redirects < redirectsAllowed) {
					address = next;
					redirects += 1;
					tries -= 1;
					continue;
				}
				if (next && download && !inside(next)) response = await ask(next.href, { signal: AbortSignal.timeout(downloadMs), headers: { "user-agent": "numaru-github" } });
				text = await response.text();
			} catch (error) {
				if (safe && again) {
					await sleep(1000 * 2 ** tries);
					continue;
				}
				throw new GitHubError("network", `${name}: ${error.cause?.message ?? error.message}`, safe ? "check the connection" : "it may have worked before the connection broke; read the target before you send it again");
			}
			const answer = download && response.ok ? text : asJson(text);
			if (safe && response.status === 401 && !renewed) {
				renewed = true;
				token.forget();
				if ((await token.get().catch(() => known)).token !== known.token) continue;
			}
			const inAnswer = Array.isArray(answer?.errors) && answer.errors.some((entry) => entry?.type === "RATE_LIMITED");
			const pause = inAnswer ? Number(response.headers.get("x-ratelimit-reset") ?? Number.NaN) * 1000 - now() || longestPause : limited(response, answer, now());
			if (pause !== undefined) {
				if (safe && pause <= longestPause && again) {
					await sleep(Math.max(pause, 1000));
					continue;
				}
				throw new GitHubError("rate_limited", `GitHub's limit is reached (${name})`, `free again at ${new Date(now() + pause).toISOString()}`);
			}
			if (response.status >= 500 && safe && again) {
				await sleep(1000 * 2 ** tries);
				continue;
			}
			if (response.ok) return { answer, headers: response.headers };
			const problem = failure(response.status, answer, name);
			if (problem.kind === "server" && !safe) problem.hint = "it may have worked all the same; read the target before you send it again";
			throw problem;
		}
	}

	const rest = async (method, path, { query, ...options } = {}) => (await call(method, place(path, query), options)).answer;

	/** Up to `limit` rows, page by page. `key` names the list inside the answer. Says whether rows were left out. */
	async function list(path, limit, { query, key, keep = () => true } = {}) {
		const rows = [];
		let next = place(path, { ...query, per_page: pageSize });
		while (next && rows.length <= limit) {
			const { answer, headers } = await call("GET", next);
			const page = key ? answer?.[key] : answer;
			if (!Array.isArray(page)) throw new GitHubError("invalid_response", `${next.pathname} gave no list`, "look at it with `api rest`");
			rows.push(...page.filter(keep));
			const link = /<([^>]+)>;[^,]*rel="next"/.exec(headers.get("link") ?? "")?.[1];
			next = link && page.length > 0 ? new URL(link) : undefined;
		}
		return { items: rows.slice(0, limit), truncated: rows.length > limit };
	}

	async function graphql(query, variables = {}) {
		const { answer } = await call("POST", place("graphql"), { body: { query, variables }, safe: !/^\s*mutation\b/.test(query) });
		if (Array.isArray(answer?.errors) && answer.errors.length > 0) {
			const kind = { NOT_FOUND: "not_found", FORBIDDEN: "forbidden" }[answer.errors[0].type] ?? "graphql";
			throw new GitHubError(kind, answer.errors.map((entry) => entry.message).join("; "), kind === "forbidden" ? "the token may not read or change this; `auth status` shows the scopes" : "check owner/name, the number and the ids");
		}
		if (!answer?.data) throw new GitHubError("invalid_response", "the answer holds no data", "");
		return answer.data;
	}

	async function repo(given) {
		const found = parseRepo(given ?? (await origin()) ?? "");
		if (found) return found;
		throw new GitHubError("usage", given ? `not a GitHub repository: ${given}` : "this folder has no origin on GitHub", "pass --repo owner/name");
	}

	return { rest, list, graphql, repo, hide, serialize: (result, space) => serialize(result, clean, space), sleep, now, headers: async (path) => (await call("GET", place(path))).headers, download: async (path) => (await call("GET", place(path), { download: true })).answer, source: async () => (await token.get()).from };
}
