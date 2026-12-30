import { Buffer } from "node:buffer";
import { GitHubError, parseRepo } from "./wire.mjs";

const write = (about, options, run) => ({ about, options, readOnly: false, run });
const usage = (message) => { throw new GitHubError("usage", message); };
const zero = "0".repeat(40);
function oid(value) {
	if (!/^[a-f0-9]{40}$/i.test(value) || value === zero) usage("give a full nonzero SHA");
	return value.toLowerCase();
}
function refName(value) {
	if (!/^[a-z0-9_][\w./-]*$/i.test(value) || value === "HEAD" || value.startsWith("refs/") || value.includes("..") ||
		value.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))) usage("invalid short ref name");
	return value;
}
function confirm(actual, expected) {
	if (actual !== expected) usage(`--confirm must repeat ${expected} exactly`);
}
async function verified(gh, full) {
	const data = await gh.rest("GET", `repos/${full}`);
	if (data.full_name !== full) throw new GitHubError("conflict", "repository identity changed; check owner/name and casing");
	return data;
}

function references(namespace) {
	return {
		create: write("Create a branch or lightweight tag at a full SHA", { name: "text!", sha: "text!" }, async (gh, args) => {
			const ref = `refs/${namespace}/${refName(args.name)}`;
			const sha = oid(args.sha);
			const { full } = await gh.repo(args.repo);
			await gh.rest("POST", `repos/${full}/git/refs`, { body: { ref, sha } });
			return { repo: full, ref, sha };
		}),
		delete: write("Repeat --name with --confirm and match the exact ref object SHA", { name: "text!", confirm: "text!", "match-head": "text!" }, async (gh, args) => {
			const name = refName(args.name);
			confirm(args.confirm, name);
			const beforeOid = oid(args.matchHead);
			const { full } = await gh.repo(args.repo);
			const data = await verified(gh, full);
			if (namespace === "heads" && (!data.default_branch || data.default_branch === name)) throw new GitHubError("forbidden", "cannot exclude default branch");
			const ref = `refs/${namespace}/${name}`;
			const current = await gh.rest("GET", `repos/${full}/git/ref/${namespace}/${name}`);
			if (current.ref !== ref || current.object?.sha !== beforeOid) throw new GitHubError("conflict", "ref changed");
			if (!data.node_id) throw new GitHubError("invalid_response", "missing repository ID");
			// Unlike REST DELETE, updateRefs checks beforeOid at write time. The zero OID denotes deletion.
			const result = await gh.graphql(`mutation($input:UpdateRefsInput!) { updateRefs(input:$input) { clientMutationId } }`, {
				input: { repositoryId: data.node_id, refUpdates: [{ name: ref, beforeOid, afterOid: zero }] },
			});
			if (!result.updateRefs) throw new GitHubError("invalid_response", "missing ref update outcome");
			return { repo: full, ref, deleted: true };
		}),
	};
}

function setting(action) {
	return write(`${action} the repository; --confirm owner/name`, { confirm: "text!", ...(action === "rename" ? { name: "text!" } : {}) }, async (gh, args) => {
		const { full, owner } = await gh.repo(args.repo);
		confirm(args.confirm, full);
		if (action === "rename" && (!args.name || parseRepo(`${owner}/${args.name}`)?.name !== args.name)) usage("give a repository name without owner");
		const body = action === "rename" ? { name: args.name } : { archived: action === "archive" };
		await verified(gh, full);
		const changed = await gh.rest("PATCH", `repos/${full}`, { body });
		return { repo: changed.full_name, archived: changed.archived, url: changed.html_url };
	});
}

const fileOptions = { branch: "text!", message: "text!", "match-head": "text!", confirm: "text!" };
function changes(files) {
	if (!Array.isArray(files) || !files.length) usage("give a nonempty array of file changes");
	const paths = new Set();
	const additions = [], deletions = [];
	for (const file of files) {
		const path = file?.path;
		if (typeof path !== "string" || /[\p{Cc}\\]/u.test(path) || paths.has(path) ||
			path.split("/").some(part => !part.trim() || [".", "..", ".git"].includes(part.toLowerCase()))) usage("expected distinct repository-relative file paths");
		paths.add(path);
		if (Object.keys(file).length !== 2) usage("each file needs path and either content or delete:true");
		if (file.delete === true) deletions.push({ path });
		else if (typeof file.content === "string") additions.push({ path, contents: Buffer.from(file.content).toString("base64") });
		else usage("give text content or delete:true");
	}
	return { additions, deletions };
}
async function commit(gh, args, files) {
	const branchName = refName(args.branch);
	const expectedHeadOid = oid(args.matchHead);
	const fileChanges = changes(files);
	const [headline, ...lines] = args.message.split("\n");
	if (!headline.trim()) usage("give a commit headline");
	const { full } = await gh.repo(args.repo);
	const input = { branch: { repositoryNameWithOwner: full, branchName }, expectedHeadOid, fileChanges,
		message: { headline, body: lines.length ? lines.join("\n") : undefined } };
	const result = await gh.graphql(`mutation($input:CreateCommitOnBranchInput!) {
		createCommitOnBranch(input:$input) { commit { oid url } }
	}`, { input });
	const created = result.createCommitOnBranch?.commit;
	if (!created?.oid) throw new GitHubError("invalid_response", "missing commit SHA");
	return { repo: full, branch: branchName, sha: created.oid, url: created.url };
}

const repo = {
	archive: setting("archive"), unarchive: setting("unarchive"), rename: setting("rename"),
	clone: { about: "Read-only HTTPS clone plan; no local checkout", options: {}, readOnly: true, async run(gh, args) {
		const { full } = await gh.repo(args.repo);
		const data = await verified(gh, full);
		return { repo: full, url: `https://github.com/${full}.git`, defaultBranch: data.default_branch };
	} },
	fork: write("Request a fork under the signed-in account", {}, async (gh, args) => {
		const { full } = await gh.repo(args.repo);
		const fork = await gh.rest("POST", `repos/${full}/forks`, { body: {} });
		return { repo: fork.full_name, source: full, url: fork.html_url };
	}),
	sync: write("Merge upstream into a fork; repeat --branch with --confirm", { branch: "text!", confirm: "text!" }, async (gh, args) => {
		const branch = refName(args.branch);
		confirm(args.confirm, branch);
		const { full } = await gh.repo(args.repo);
		if ((await verified(gh, full)).fork !== true) usage("sync needs a fork");
		const result = await gh.rest("POST", `repos/${full}/merge-upstream`, { body: { branch } });
		return { repo: full, branch, mergeType: result.merge_type };
	}),
	star: write("Star as the signed-in user", {}, async (gh, args) => {
		const { full } = await gh.repo(args.repo);
		await gh.rest("PUT", `user/starred/${full}`);
		return { repo: full, starred: true };
	}),
	"autolink-create": write("Link a prefix to an HTTPS template containing <num>", { prefix: "text!", "url-template": "text!" }, async (gh, args) => {
		const url = URL.parse(args.urlTemplate);
		if (!args.prefix.trim() || url?.protocol !== "https:" || url.username || url.password || !args.urlTemplate.includes("<num>")) usage("give a prefix and HTTPS URL template with <num>");
		const { full } = await gh.repo(args.repo);
		const result = await gh.rest("POST", `repos/${full}/autolinks`, { body: { key_prefix: args.prefix, url_template: args.urlTemplate } });
		return { repo: full, id: result.id };
	}),
	"autolink-delete": { number: true, ...write("Repeat the autolink ID with --confirm", { confirm: "number!" }, async (gh, args) => {
		confirm(args.confirm, args.number);
		const { full } = await gh.repo(args.repo);
		await verified(gh, full);
		await gh.rest("DELETE", `repos/${full}/autolinks/${args.number}`);
		return { repo: full, id: args.number, deleted: true };
	}) },
	"put-file": write("Create or replace UTF-8 text; --confirm path", { ...fileOptions, path: "text!", content: "text!" }, async (gh, args) => {
		confirm(args.confirm, args.path);
		return commit(gh, args, [{ path: args.path, content: args.content }]);
	}),
	"delete-file": write("Delete one file; --confirm path", { ...fileOptions, path: "text!" }, async (gh, args) => {
		confirm(args.confirm, args.path);
		return commit(gh, args, [{ path: args.path, delete: true }]);
	}),
	"commit-files": write("Commit JSON [{path,content} or {path,delete:true}]; --confirm branch", { ...fileOptions, files: "json!" }, async (gh, args) => {
		confirm(args.confirm, args.branch);
		return commit(gh, args, args.files);
	}),
};

export const repositoryMore = { branch: references("heads"), tag: references("tags"), repo };
