import { GitHubError } from "./wire.mjs";
import { projects, connection } from "./projects.mjs";

// Routes are constants. Substitutions are single segments, never paths or query syntax.
function segment(value) {
	if (!value || /^\.{1,2}$/.test(value)) throw new GitHubError("usage", "invalid path segment");
	return encodeURIComponent(value);
}
function read(route, { list = false, key, filters = {}, options = {}, shape = (row) => row } = {}) {
	const fields = Array.from(route.matchAll(/:(\w+)/g), ([, name]) => name);
	return {
		about: `${list ? "List" : "Read"} ${route}`,
		readOnly: true,
		number: fields.includes("number"),
		options: {
			...Object.fromEntries(fields.filter((name) => name !== "number").map((name) => [name, "text!"])),
			...(list ? { limit: "number" } : {}), ...Object.fromEntries(Object.keys(filters).map((name) => [name, "text"])), ...options,
		},
		async run(gh, args) {
			const base = route.startsWith("/") ? `repos/${(await gh.repo(args.repo)).full}` : "";
			const path = base + route.replace(/:(\w+)/g, (_, name) => segment(args[name]));
			const query = Object.fromEntries(Object.entries(filters).filter(([name]) => args[name] !== undefined).map(([name, field]) => [field, args[name]]));
			if (!list) return shape(await gh.rest("GET", path, { query }));
			const page = await gh.list(path, args.limit ?? 30, { key, query });
			return { items: page.items.map(shape), truncated: page.truncated };
		},
	};
}
const rows = (route, key, filters, shape) => read(route, { list: true, key, filters, shape });
const metadata = (...names) => (row) => Object.fromEntries(names.map((key) => [key, row[key]]));
const alert = metadata("number", "state", "html_url", "created_at", "updated_at", "secret_type", "dismissed_at");
const alertKind = { kind: ["!", "dependabot", "code-scanning", "secret-scanning"] };
const gist = metadata("id", "description", "public", "html_url", "updated_at");
const space = metadata("id", "name", "display_name", "state", "web_url", "created_at");
const discussionFields = "id number title url closed createdAt author { login }";
function discussion(field) {
	return {
		about: `Repository ${field}`, readOnly: true, number: field === "discussion",
		options: field === "discussion" ? {} : { limit: "number" },
		async run(gh, { repo, number, limit }) {
			const { owner, name } = await gh.repo(repo);
			const load = async (part, extra, vars) => {
				const result = await gh.graphql(`query($owner:String!,$name:String!${extra}){repository(owner:$owner,name:$name){${part}}}`, { owner, name, ...vars });
				return result.repository?.[field];
			};
			if (number) return load(`discussion(number:$number){${discussionFields} body}`, ",$number:Int!", { number });
			return connection(limit, (page, extra, vars) => load(`${field}${page}{nodes{${field === "discussions" ? discussionFields : "id name slug"}} pageInfo{hasNextPage endCursor}}`, extra, vars));
		},
	};
}
export const groups = {
	project: projects,
	workflow: { list: rows("/actions/workflows", "workflows"), view: read("/actions/workflows/:workflow") },
	cache: { list: rows("/actions/caches", "actions_caches", { ref: "ref", key: "key" }) },
	commit: {
		list: rows("/commits", undefined, { ref: "sha", author: "author", path: "path", since: "since", until: "until" }),
		view: read("/commits/:ref"), status: read("/commits/:ref/status"), checks: rows("/commits/:ref/check-runs", "check_runs"),
	},
	check: { annotations: rows("/check-runs/:number/annotations") },
	branch: { list: rows("/branches"), view: read("/branches/:branch") },
	tag: { list: rows("/tags"), view: read("/git/ref/tags/:tag") },
	comment: { view: read("/issues/comments/:number") },
	"branch-protection": { view: read("/branches/:branch/protection") },
	gist: { list: rows("gists", undefined, { since: "since" }, gist), view: read("gists/:id", { shape: (row) => ({ ...gist(row), files: Object.keys(row.files ?? {}) }) }) },
	discussion: { list: discussion("discussions"), view: discussion("discussion"), categories: discussion("discussionCategories") },
	milestone: { list: rows("/milestones", undefined, { state: "state" }), view: read("/milestones/:number") },
	codespace: { list: rows("user/codespaces", "codespaces", {}, space), view: read("user/codespaces/:name", { shape: space }) },
	attestation: { list: rows("/attestations/:digest", "attestations") },
	"ssh-key": { list: rows("user/keys", undefined, {}, metadata("id", "title", "created_at", "verified")) },
	"gpg-key": { list: rows("user/gpg_keys", undefined, {}, metadata("id", "key_id", "created_at", "expires_at")) },
	status: { view: { about: "Inbox, assigned issues and review requests", readOnly: true, options: { limit: "number" }, async run(gh, { limit = 10 }) {
		const search = (q) => gh.list("search/issues", limit, { key: "items", query: { q } });
		const [assigned, reviews, inbox] = await Promise.all([search("is:open is:issue assignee:@me"), search("is:open is:pr review-requested:@me"), gh.list("notifications", limit)]);
		return { assigned, reviews, inbox };
	} } },
	org: { list: rows("user/orgs"), members: rows("orgs/:org/members"), teams: rows("orgs/:org/teams"), "team-members": rows("orgs/:org/teams/:team/members") },
	user: { view: { about: "Account by login, or current user", readOnly: true, options: { login: "text" }, run: (gh, { login }) => gh.rest("GET", login ? `users/${segment(login)}` : "user") } },
	notification: { list: rows("notifications", undefined, { since: "since", before: "before" }) },
	alert: {
		list: read("/:kind/alerts", { list: true, options: alertKind, filters: { state: "state" }, shape: alert }),
		view: read("/:kind/alerts/:number", { options: alertKind, shape: alert }), advisories: rows("/security-advisories"),
	},
	deployment: {
		list: rows("/deployments", undefined, { ref: "ref", environment: "environment" }), statuses: rows("/deployments/:number/statuses"),
		environments: rows("/environments", "environments"), pending: rows("/actions/runs/:number/pending_deployments"),
	},
	webhook: {
		list: rows("/hooks", undefined, {}, metadata("id", "name", "active", "events", "updated_at")),
		deliveries: rows("/hooks/:number/deliveries", undefined, {}, metadata("id", "event", "status_code", "delivered_at", "duration")),
	},
};
function assigned(type) {
	return { about: "Open work involving the current account", readOnly: true, options: { limit: "number" }, async run(gh, { repo, limit = 30 }) {
		const { full } = await gh.repo(repo);
		return gh.list("search/issues", limit, { key: "items", query: { q: `repo:${full} is:open is:${type} involves:@me` } });
	} };
}
function contents(directory) {
	return { about: directory ? "List repository directory" : "Read repository file", readOnly: true, options: { path: directory ? "text" : "text!", ref: "text" }, async run(gh, { repo, path, ref }) {
		const { full } = await gh.repo(repo);
		const suffix = path ? "/" + path.split("/").map(segment).join("/") : "";
		const result = await gh.rest("GET", `repos/${full}/contents${suffix}`, { query: { ref } });
		if (directory !== Array.isArray(result)) throw new GitHubError("usage", "wrong repository entry type");
		if (directory) return { items: result.map(metadata("name", "path", "sha", "type", "size")), truncated: result.length >= 1000 };
		if (result.encoding !== "base64") throw new GitHubError("invalid_response", "file unavailable or too large");
		return { path, sha: result.sha, text: Buffer.from(result.content, "base64").toString("utf8") };
	} };
}
export const additions = {
	pr: {
		status: assigned("pr"),
		"queue-view": { about: "Inspect a branch merge queue", readOnly: true, options: { branch: "text" }, async run(gh, { repo, branch }) {
			const { owner, name } = await gh.repo(repo);
			const data = await gh.graphql(`query($owner:String!,$name:String!,$branch:String){repository(owner:$owner,name:$name){mergeQueue(branch:$branch){url entries(first:100){nodes{position state pullRequest{number title}} pageInfo{hasNextPage}}}}}`, { owner, name, branch });
			return data.repository.mergeQueue;
		} },
	},
	api: { rate: read("rate_limit") },
	run: { job: read("/actions/jobs/:number"), artifacts: rows("/actions/runs/:number/artifacts", "artifacts"), attempt: read("/actions/runs/:number/attempts/:attempt"), usage: read("/actions/runs/:number/timing") },
	issue: { status: assigned("issue"), timeline: rows("/issues/:number/timeline"), reactions: rows("/issues/:number/reactions"), parent: read("/issues/:number/parent"), "sub-issues": rows("/issues/:number/sub_issues") },
	release: { get: read("/releases/:number") }, label: { view: read("/labels/:name") }, ruleset: { check: rows("/rules/branches/:branch") },
	repo: {
		"read-dir": contents(true), "read-file": contents(false),
		url: { about: "Repository web address", readOnly: true, run: async (gh, { repo }) => ({ url: `https://github.com/${(await gh.repo(repo)).full}` }) },
		list: rows("user/repos"), collaborators: rows("/collaborators"), invitations: rows("/invitations"), permission: read("/collaborators/:login/permission"),
		stargazers: rows("/stargazers"), tree: read("/git/trees/:ref"), compare: read("/compare/:base...:head"),
		"autolink-list": rows("/autolinks"), "autolink-view": read("/autolinks/:number"), "deploy-key-list": rows("/keys", undefined, {}, metadata("id", "title", "read_only")),
		"gitignore-list": rows("gitignore/templates"), "gitignore-view": read("gitignore/templates/:name"), "license-list": rows("licenses"), "license-view": read("licenses/:name"),
	},
};
