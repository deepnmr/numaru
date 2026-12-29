#!/usr/bin/env node
// GitHub from the command line, for an agent: one JSON answer on stdout, one JSON error on stderr.
//   node github.mjs <group> <command> [number] [--repo owner/name] [options]      --help at every level
// Without --repo the origin of the current folder counts. --pick a,b.c prints only these fields. Every option that takes text
// also exists as --<option>-file <path, or - for stdin>.
// Exit 0 done; `pr checks`, `pr wait` and `run wait`: 0 passed, 8 not finished, 1 anything else; 1 an error, 2 a wrong call.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { labelCreate, labelDelete, labelList, releaseCreate, releaseList, releaseView, repoCreate, repoDelete, repoEdit, repoView, rulesetCreate, rulesetDelete, rulesetList, rulesetView, search, secretDelete, secretList, secretSet, variableDelete, variableList, variableSet } from "./admin.mjs";
import { prAttach } from "./attach.mjs";
import { prChecks, prWait, runWait } from "./checks.mjs";
import { prDequeue, prGuard, prQueue } from "./guard.mjs";
import { comment, issueClose, issueComments, issueCreate, issueEdit, issueList, issueView } from "./issues.mjs";
import { prClose, prCreate, prDiff, prEdit, prFiles, prList, prMerge, prReady, prReply, prResolve, prReview, prReviews, prUpdateBranch, prView } from "./pulls.mjs";
import { runAnnotations, runCancel, runList, runLogs, runRerun, runStart, runView } from "./runs.mjs";
import { createGitHub, GitHubError } from "./wire.mjs";

const verdictExit = ({ verdict }) => (verdict === "pass" ? 0 : verdict === "timeout" ? 8 : 1);
const checksExit = ({ checks }) => (checks.some((check) => ["fail", "cancel"].includes(check.bucket)) ? 1 : checks.some((check) => check.bucket === "pending") ? 8 : 0);

async function apiRest(gh, { path, method = "GET", query = [], body, paginate, limit = 1000, key }) {
	const pairs = Object.fromEntries(query.map((entry) => [entry.split("=")[0], entry.slice(entry.indexOf("=") + 1)]));
	if (!paginate) return gh.rest(method, path, { query: pairs, body });
	if (method !== "GET") throw new GitHubError("usage", "--paginate is for GET", "");
	return gh.list(path, limit, { query: pairs, key });
}

async function authStatus(gh) {
	const [source, headers, user] = [await gh.source(), await gh.headers("rate_limit"), await gh.rest("GET", "user")];
	return { login: user.login, source, scopes: headers.get("x-oauth-scopes")?.split(", ").filter(Boolean) ?? null, note: headers.get("x-oauth-scopes") === null ? "a token with fine permissions does not tell them" : undefined };
}

// An option is "text", "number", "flag", "list" (may be given again) or "json"; "!" means that it must be there; a list of
// words allows only these. `number` stands for the first plain word, which may also be the address of the page.
const waiting = { interval: "number", timeout: "number" };
const text = { title: "text", body: "text" };
/** @type {Record<string, Record<string, { about: string; number?: boolean | "optional"; word?: string; options?: Record<string, string | string[]>; run: (gh: any, args: any) => Promise<any>; exit?: (result: any) => number }>>} */
export const commands = {
	pr: {
		view: { about: "state, head and base commit, mergeState, review decision; --comments N and --commits N add the latest", number: true, options: { comments: "number", commits: "number", "no-body": "flag" }, run: prView },
		list: { about: "pull requests, latest change first", options: { state: ["open", "closed", "merged", "all"], base: "text", head: "text", author: "text", label: "list", limit: "number" }, run: prList },
		checks: { about: "every check with bucket pass, fail, pending, skipping or cancel, and its run", number: true, options: { required: "flag", only: "list" }, run: prChecks, exit: checksExit },
		wait: { about: "waits for the checks: pass, fail, timeout, no_checks or head_moved. --head: the commit you verified. --all: not only until the first failure. --interval seconds (30), --timeout minutes (60), --grace seconds (120)", number: true, options: { head: "text", required: "flag", all: "flag", grace: "number", ...waiting }, run: prWait, exit: verdictExit },
		files: { about: "changed files; --patch adds the lines", number: true, options: { patch: "flag", limit: "number" }, run: prFiles },
		diff: { about: "the whole difference, cut at --max-bytes (200000)", number: true, options: { "max-bytes": "number" }, run: prDiff },
		create: { about: "opens one; the base is the default branch unless given", options: { title: "text!", head: "text!", base: "text", body: "text", draft: "flag", label: "list", reviewer: "list" }, run: prCreate },
		edit: { about: "changes title, body, base, state, labels, reviewers", number: true, options: { ...text, base: "text", state: ["open", "closed"], "add-label": "list", "remove-label": "list", "add-reviewer": "list", "remove-reviewer": "list" }, run: prEdit },
		comment: { about: "writes into the conversation; --edit <id> replaces one", number: true, options: { body: "text!", edit: "number" }, run: comment },
		ready: { about: "takes a draft into review; --undo makes it a draft again", number: true, options: { undo: "flag" }, run: prReady },
		close: { about: "closes without merging", number: true, options: { comment: "text", "delete-branch": "flag" }, run: prClose },
		"update-branch": { about: "merges the base into the branch on GitHub", number: true, options: { "match-head": "text!" }, run: prUpdateBranch },
		merge: { about: "merges exactly the commit --match-head; a branch that moved is refused as conflict. --auto merges when the checks are done. A frozen repository (MERGE_FREEZE) refuses, unless --override-guard gives the reason, which is posted on the pull request", number: true, options: { "match-head": "text!", method: ["merge", "squash", "rebase"], subject: "text", body: "text", auto: "flag", "delete-branch": "flag", "override-guard": "text" }, run: prMerge },
		guard: { about: "whether the merge guard lets it through: the MERGE_FREEZE variable and a merge-guard status on the head", number: true, run: prGuard },
		queue: { about: "puts it into the merge queue at exactly --match-head; the merge guard holds here too", number: true, options: { "match-head": "text!", "override-guard": "text" }, run: prQueue },
		dequeue: { about: "takes it out of the merge queue", number: true, run: prDequeue },
		attach: { about: "pictures as evidence: one commit on refs/pr-assets/<number> (no branch), Markdown with their addresses. --file up to 10 PNG, JPEG, GIF or WebP, 10 MiB each, 25 MiB together; --alt for each; --append-to-body", number: true, options: { file: "list", alt: "list", ref: "text", "append-to-body": "flag" }, run: prAttach },
		reviews: { about: "reviews and the threads on lines; --unresolved leaves only the open threads", number: true, options: { unresolved: "flag" }, run: prReviews },
		review: { about: "gives a review; --comments is a JSON list of {path, line, body, startLine?, side?}", number: true, options: { event: ["!", "approve", "request_changes", "comment"], body: "text", comments: "json" }, run: prReview },
		reply: { about: "answers in a thread of `pr reviews`", options: { thread: "text!", body: "text!" }, run: prReply },
		resolve: { about: "marks a thread as settled; --undo opens it again", options: { thread: "text!", undo: "flag" }, run: prResolve },
	},
	issue: {
		view: { about: "one issue with its text", number: true, run: issueView },
		comments: { about: "the conversation of an issue or pull request, oldest first", number: true, options: { since: "text", limit: "number" }, run: issueComments },
		list: { about: "issues without pull requests, latest change first", options: { state: ["open", "closed", "all"], label: "list", assignee: "text", author: "text", limit: "number" }, run: issueList },
		create: { about: "opens an issue", options: { title: "text!", body: "text", label: "list", assignee: "list" }, run: issueCreate },
		edit: { about: "changes title, body, state, labels, assignees", number: true, options: { ...text, state: ["open", "closed"], "add-label": "list", "remove-label": "list", "add-assignee": "list", "remove-assignee": "list" }, run: issueEdit },
		comment: { about: "writes into the conversation; --edit <id> replaces one", number: true, options: { body: "text!", edit: "number" }, run: comment },
		close: { about: "closes an issue", number: true, options: { reason: ["completed", "not_planned"], comment: "text" }, run: issueClose },
	},
	run: {
		list: { about: "workflow runs, latest first", options: { workflow: "text", branch: "text", sha: "text", event: "text", status: "text", limit: "number" }, run: runList },
		view: { about: "one run with its jobs and their failed steps", number: true, run: runView },
		logs: { about: "logs of the failed jobs, last 150 lines each; --grep '##\\[error\\]' shows the cause. --step takes a number or part of a name", number: "optional", options: { job: "number", attempt: "number", "all-jobs": "flag", step: "text", grep: "text", tail: "number", head: "number", full: "flag", "max-bytes": "number", output: "text" }, run: runLogs },
		annotations: { about: "what the failed jobs marked on lines of files", number: true, options: { "all-jobs": "flag" }, run: runAnnotations },
		wait: { about: "waits for one run: pass, fail or timeout. After `run rerun` pass --attempt with its nextAttempt", number: true, options: { attempt: "number", ...waiting }, run: runWait, exit: verdictExit },
		rerun: { about: "runs it again; --failed only the failed jobs", number: true, options: { failed: "flag" }, run: runRerun },
		cancel: { about: "stops a run", number: true, run: runCancel },
		start: { about: "starts a workflow that allows it by hand; --input name=value", options: { workflow: "text!", ref: "text", input: "list" }, run: runStart },
	},
	repo: {
		view: { about: "visibility, default branch, merge settings, topics", run: repoView },
		create: { about: "makes one, private unless --visibility says otherwise; --org for an organization", options: { name: "text!", org: "text", visibility: ["private", "public", "internal"], description: "text", homepage: "text", "auto-init": "flag" }, run: repoCreate },
		edit: { about: "changes settings: description, homepage, visibility, default branch, merge ways, auto merge, branch deletion, topics", options: { description: "text", homepage: "text", visibility: ["private", "public", "internal"], "default-branch": "text", "allow-merge": "list", "deny-merge": "list", "auto-merge": ["on", "off"], "delete-branch": "flag", "keep-branch": "flag", topics: "list" }, run: repoEdit },
		delete: { about: "deletes it for good; --confirm repeats owner/name", options: { confirm: "text!" }, run: repoDelete },
	},
	label: {
		list: { about: "the labels of the repository", options: { limit: "number" }, run: labelList },
		create: { about: "a new label; --color six hex digits", options: { name: "text!", color: "text", description: "text" }, run: labelCreate },
		delete: { about: "removes a label from the repository and from everything that had it", options: { name: "text!" }, run: labelDelete },
	},
	release: {
		list: { about: "releases, latest first", options: { limit: "number" }, run: releaseList },
		view: { about: "one release by tag, or latest", word: "tag", run: releaseView },
		create: { about: "publishes a release; --draft keeps it hidden", options: { tag: "text!", title: "text", notes: "text", target: "text", draft: "flag", prerelease: "flag", "generate-notes": "flag" }, run: releaseCreate },
	},
	ruleset: {
		list: { about: "the rulesets of the repository", run: rulesetList },
		view: { about: "one ruleset with its rules, conditions and who may pass it", number: true, run: rulesetView },
		create: { about: "a ruleset from --definition (JSON in the shape of GitHub's ruleset API, best from a file)", options: { definition: "json!" }, run: rulesetCreate },
		delete: { about: "removes a ruleset", number: true, run: rulesetDelete },
	},
	search: {
		repos: { about: "repositories", options: { query: "text!", limit: "number" }, run: (gh, args) => search(gh, { ...args, kind: "repos" }) },
		issues: { about: "issues and pull requests", options: { query: "text!", limit: "number" }, run: (gh, args) => search(gh, { ...args, kind: "issues" }) },
		code: { about: "code", options: { query: "text!", limit: "number" }, run: (gh, args) => search(gh, { ...args, kind: "code" }) },
		commits: { about: "commits", options: { query: "text!", limit: "number" }, run: (gh, args) => search(gh, { ...args, kind: "commits" }) },
	},
	secret: {
		list: { about: "names of the Actions secrets, never their values; --environment for one environment", options: { environment: "text" }, run: secretList },
		set: { about: "sets one; the value only from --input <file, or - for stdin>, sealed here with the repository's key", options: { name: "text!", input: "text!", environment: "text" }, run: (gh, args) => secretSet(gh, args) },
		delete: { about: "removes one", options: { name: "text!", environment: "text" }, run: secretDelete },
	},
	variable: {
		list: { about: "Actions variables with their values", options: { environment: "text" }, run: variableList },
		set: { about: "sets one; variables are not secret", options: { name: "text!", value: "text!", environment: "text" }, run: variableSet },
		delete: { about: "removes one", options: { name: "text!", environment: "text" }, run: variableDelete },
	},
	api: {
		rest: { about: "any path of the REST API; --paginate collects a list, --key names it inside the answer", word: "path", options: { method: ["GET", "POST", "PUT", "PATCH", "DELETE"], query: "list", body: "json", paginate: "flag", key: "text", limit: "number" }, run: apiRest },
		graphql: { about: "one GraphQL request", options: { query: "text!", variables: "json" }, run: (gh, { query, variables }) => gh.graphql(query, variables) },
	},
	auth: { status: { about: "whose login is used, where it comes from, and its scopes; never the token", run: authStatus } },
};

const wrong = (message, hint = "") => new GitHubError("usage", message, hint);
const camel = (name) => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

function convert(name, type, value) {
	if (Array.isArray(type)) {
		if (!type.includes(value) || value === "!") throw wrong(`--${name} takes ${type.filter((word) => word !== "!").join(", ")}, not ${value}`);
		return value;
	}
	if (type === "number") {
		if (!/^\d{1,15}$/.test(value)) throw wrong(`--${name} takes a whole number, not ${value}`);
		return Number(value);
	}
	if (type !== "json") return value;
	try {
		return JSON.parse(value);
	} catch (error) {
		throw wrong(`--${name} is not JSON: ${error.message}`);
	}
}

/** The arguments of one command as an object, or a usage error that names what was wrong. */
export function parseArguments(command, words, read = (path) => readFileSync(path === "-" ? 0 : path, "utf8")) {
	const options = { repo: "text", pick: "text", ...command.options };
	const args = {};
	const plain = [];
	for (let at = 0; at < words.length; at++) {
		if (!words[at].startsWith("--")) {
			plain.push(words[at]);
			continue;
		}
		const [, given, inline] = /^--([^=]*)(?:=([\s\S]*))?$/.exec(words[at]);
		const fromFile = !(given in options) && given.endsWith("-file");
		const name = fromFile ? given.slice(0, -5) : given;
		const type = Object.hasOwn(options, name) ? options[name] : undefined;
		const kind = typeof type === "string" ? type.replace("!", "") : type;
		if (!type || (fromFile && kind !== "text" && kind !== "json")) throw wrong(`there is no option --${given}`, `options: ${Object.keys(options).map((option) => `--${option}`).join(" ")}`);
		if (kind === "flag") {
			if (inline !== undefined) throw wrong(`--${name} takes no value`);
			args[camel(name)] = true;
			continue;
		}
		const value = inline ?? words[++at];
		if (value === undefined) throw wrong(`--${given} needs a value`);
		if (kind === "list") (args[camel(name)] ??= []).push(...(name === "input" || name === "query" ? [value] : value.split(",")));
		else args[camel(name)] = convert(name, kind, fromFile ? read(value) : value);
	}
	const [first, ...rest] = plain;
	if (command.number && first !== undefined) {
		const page = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:pull|issues|actions\/runs)\/(\d+)/.exec(first);
		args.number = convert("number", "number", page?.[2] ?? first.replace(/^#/, ""));
		if (page) args.repo ??= page[1];
	} else if (command.word && first !== undefined) args[command.word] = first;
	if (rest.length || (first !== undefined && !command.number && !command.word)) throw wrong(`not understood: ${(command.number || command.word ? rest : plain).join(" ")}`, "put texts with spaces in quotes");
	if (command.number === true && !args.number) throw wrong("the number is missing");
	if (command.word && !args[command.word]) throw wrong(`the ${command.word} is missing`);
	for (const [name, type] of Object.entries(options)) if ((type.includes("!") || (typeof type === "string" && type.endsWith("!"))) && args[camel(name)] === undefined) throw wrong(`--${name} is missing`);
	return args;
}

/** Only the named fields. In a list each entry is cut in the same way. */
export function pick(value, paths) {
	if (Array.isArray(value)) return value.map((entry) => pick(entry, paths));
	if (value === null || typeof value !== "object") return value;
	const parts = new Map();
	for (const path of paths) {
		const [first, ...rest] = path.split(".");
		parts.set(first, [...(parts.get(first) ?? []), ...(rest.length ? [rest.join(".")] : [])]);
	}
	return Object.fromEntries([...parts].map(([name, deeper]) => [name, deeper.length ? pick(value[name] ?? null, deeper) : (value[name] ?? null)]));
}

const shown = (name, type) => (type === "flag" ? `--${name}` : Array.isArray(type) ? `--${name} ${type.filter((word) => word !== "!").join("|")}` : `--${name} <${type.replace("!", "")}>`);

export function help(group, name) {
	const line = ([command, { about }]) => `  ${command.padEnd(14)} ${about}`;
	const chosen = commands[group]?.[name];
	if (chosen) {
		const options = Object.entries(chosen.options ?? {}).map(([option, type]) => (type.includes("!") ? shown(option, type) : `[${shown(option, type)}]`));
		return `github.mjs ${group} ${name}${chosen.number ? (chosen.number === true ? " <number>" : " [number]") : chosen.word ? ` <${chosen.word}>` : ""} ${[...options, "[--repo owner/name]", "[--pick a,b.c]"].join(" ")}\n${chosen.about}`;
	}
	if (commands[group]) return `github.mjs ${group} <command>\n${Object.entries(commands[group]).map(line).join("\n")}`;
	return `github.mjs <group> <command> [number] [--repo owner/name] [--pick a,b.c] [options]\n${Object.entries(commands).map(([entry, list]) => `${entry}\n${Object.entries(list).map(line).join("\n")}`).join("\n")}`;
}

/** Runs one call and says what to print and how to end. */
export async function main(words, make = createGitHub) {
	const [group, name] = words;
	if (words.length === 0 || words.includes("--help") || words.includes("-h")) return { out: help(group, name), code: 0 };
	let gh;
	try {
		const command = Object.hasOwn(commands, group) && name !== undefined && Object.hasOwn(commands[group], name) ? commands[group][name] : undefined;
		if (!command) throw wrong(`there is no command ${[group, name].filter(Boolean).join(" ")}`, `see github.mjs ${Object.hasOwn(commands, group) ? `${group} ` : ""}--help`);
		const { pick: fields, ...args } = parseArguments(command, words.slice(2));
		gh = make();
		const result = await command.run(gh, args);
		return { out: await gh.hide(JSON.stringify(fields ? pick(result, fields.split(",")) : result, null, 2)), code: command.exit?.(result) ?? 0 };
	} catch (error) {
		const told = JSON.stringify({ error: { kind: error.kind ?? "error", message: error.message, hint: error.hint || undefined } }, null, 2);
		return { err: gh ? await gh.hide(told) : told, code: error.kind === "usage" ? 2 : 1 };
	}
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { out, err, code } = await main(process.argv.slice(2));
	if (out !== undefined) process.stdout.write(`${out}\n`);
	if (err !== undefined) process.stderr.write(`${err}\n`);
	process.exitCode = code;
}
