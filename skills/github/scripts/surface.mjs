import { camel, schema } from "./schema.mjs";
export { validate } from "./schema.mjs";
import { labelCreate, labelDelete, labelList, releaseCreate, releaseList, releaseView, repoCreate, repoDelete, repoEdit, repoView, rulesetList, rulesetView, search, secretDelete, secretList, secretSet, variableDelete, variableList, variableSet } from "./admin.mjs";
import { prAttach } from "./attach.mjs";
import { prChecks, prWait, runWait } from "./checks.mjs";
import { prDequeue, prGuard, prQueue } from "./guard.mjs";
import { comment, issueClose, issueComments, issueCreate, issueEdit, issueList, issueView } from "./issues.mjs";
import { prClose, prCreate, prDiff, prEdit, prFiles, prList, prMerge, prReady, prReply, prResolve, prReview, prReviews, prUpdateBranch, prView } from "./pulls.mjs";
import { runAnnotations, runCancel, runList, runLogs, runRerun, runStart, runView } from "./runs.mjs";
import { groups, additions } from "./groups.mjs";
import { reviewMore } from "./review-more.mjs";
import { community } from "./community.mjs";
import { assets } from "./assets.mjs";
import { repositoryMore } from "./repository-more.mjs";
import { miscMore } from "./misc-more.mjs";
import { GitHubError } from "./wire.mjs";

const verdictExit = ({ verdict }) => (verdict === "pass" ? 0 : verdict === "timeout" ? 8 : 1);
const checksExit = ({ checks }) => (checks.some((check) => ["fail", "cancel"].includes(check.bucket)) ? 1 : checks.some((check) => check.bucket === "pending") ? 8 : 0);

async function apiRest(gh, { path, method = "GET", query = [], body, paginate, limit = 1000, key }) {
	if (method !== "GET" || body !== undefined || /(?:secret-scanning|variables|hooks|secrets|authorizations|credentials)/i.test(path) || /[%?#\\]/.test(path)) throw new GitHubError("usage", "raw writes are disabled");
	const pairs = Object.fromEntries(query.map((entry) => [entry.split("=")[0], entry.slice(entry.indexOf("=") + 1)]));
	if (!paginate) return gh.rest(method, path, { query: pairs, body });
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
	...groups,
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
		edit: { about: "description, homepage, merge ways, auto merge, branch deletion, topics", options: { description: "text", homepage: "text", "allow-merge": "list", "deny-merge": "list", "auto-merge": ["on", "off"], "delete-branch": "flag", "keep-branch": "flag", topics: "list" }, run: repoEdit },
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
	},
	search: {
		users: { about: "users by query", options: { query: "text!", limit: "number" }, run: (gh, args) => search(gh, { ...args, kind: "users" }) },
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
		list: { about: "Actions variable names and update times", options: { environment: "text" }, run: variableList },
		set: { about: "sets one; variables are not secret", options: { name: "text!", value: "text!", environment: "text" }, run: variableSet },
		delete: { about: "removes one", options: { name: "text!", environment: "text" }, run: variableDelete },
	},
	api: {
		rest: { about: "Read a REST API path; --paginate collects a list, --key names it inside the answer", word: "path", options: { method: ["GET"], query: "list", body: "json", paginate: "flag", key: "text", limit: "number" }, run: apiRest },
		graphql: { about: "one GraphQL read query", options: { query: "text!", variables: "json" }, run: (gh, { query, variables }) => {
			if (/\bmutation\b/i.test(query)) throw new GitHubError("usage", "raw mutations are disabled");
			return gh.graphql(query, variables);
		} },
	},
	auth: { status: { about: "whose login is used, where it comes from, and its scopes; never the token", run: authStatus } },
};


for (const registry of [additions, reviewMore, community, assets, repositoryMore, miscMore]) {
	for (const [group, more] of Object.entries(registry)) Object.assign(commands[group], more);
}
// Opt in only when the positional number identifies the page itself. Copy each
// descriptor because issue and PR lock/unlock share their implementations.
for (const [group, pageType, names] of [
	["issue", "issues", "view comments edit comment close timeline reactions parent sub-issues lock unlock pin unpin delete transfer develop react add-sub-issue"],
	["pr", "pull", "view checks wait files diff edit comment ready close update-branch merge guard queue dequeue attach reviews review lock unlock line-comment dismiss-review pending-review submit-review revert checkout"],
	["run", "actions/runs", "view logs annotations wait rerun cancel artifacts attempt usage delete"],
	["deployment", "actions/runs", "pending"],
]) {
	for (const name of names.split(" ")) {
		const command = commands[group][name];
		if (!command?.number) throw new Error(`Expected a numbered command: ${group} ${name}`);
		const pageTypes = group === "issue" && name === "comments" ? [pageType, "pull"] : [pageType];
		commands[group][name] = { ...command, pageTypes };
	}
}
// Existing CLI commands are private unless explicitly reviewed. New operations default to writes.
const reads = {
	pr: "view list checks wait files diff guard reviews", issue: "view comments list", run: "list view logs annotations wait",
	repo: "view", label: "list", release: "list view", ruleset: "list view", search: "repos issues code commits users",
	secret: "list", variable: "list", auth: "status", api: "rest graphql",
};
const local = new Set(["secret.set", "secret.delete", "variable.set", "variable.delete", "repo.delete", "repo.edit", "repo.create", "pr.attach"]);
export const operations = [];
export const surface = { ops: {} };
for (const [group, list] of Object.entries(commands)) {
	const namespace = camel(group);
	const ops = surface.ops[namespace] = {};
	for (const [name, command] of Object.entries(list)) {
		if (command.cliOnly || local.has(`${group}.${name}`)) continue;
		const readOnly = command.readOnly === true || !!reads[group]?.split(" ").includes(name);
		const method = ({ "pr.queue": "enqueue", "pr.reply": "replyToThread", "pr.resolve": "resolveThread", "run.start": "dispatch", "pr.queue-view": "queue" })[`${group}.${name}`] ?? camel(name);
		const input = schema(command);
		if (group === "run" && name === "logs") delete input.properties.output;
		const description = command.about;
		ops[method] = { description, input: { json: input }, readOnly };
		operations.push({ namespace, method, command, input, readOnly, description });
	}
}
