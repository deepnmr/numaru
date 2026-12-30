import { GitHubError, redact } from "./wire.mjs";

const write = (about, options, run) => ({ about, options, readOnly: false, run });
function usage(message) { throw new GitHubError("usage", message); }
function confirm(target, repeated) {
	if (repeated !== target) usage("repeat the exact target with --confirm");
}

function removeById(label, route) {
	return {
		number: true,
		...write(`Delete one ${label} by ID; repeat the ID with --confirm`, { confirm: "number!" }, async (gh, args) => {
			const { number } = args;
			if (!Number.isSafeInteger(number) || number < 1) usage("expected a positive ID");
			confirm(number, args.confirm);
			const { full } = await gh.repo(args.repo);
			await gh.rest("DELETE", `repos/${full}/${route}/${number}`);
			return { repo: full, id: number, deleted: true };
		}),
	};
}

const variable = {
	get: {
		about: "Read Actions variable metadata only, never its value",
		readOnly: true, options: { name: "text!", environment: "text" },
		async run(gh, { repo, name, environment }) {
			if (typeof name !== "string" || !/^[a-z_]\w*$/i.test(name) || /^MERGE_FREEZE$/i.test(name)) usage("invalid or reserved variable name");
			let scope = "actions";
			if (environment !== undefined) {
				if (!environment.trim() || /^\.{1,2}$/.test(environment) || /[\p{Cc}\\]/u.test(environment)) usage("invalid environment");
				scope = `environments/${encodeURIComponent(environment)}`;
			}
			const { full } = await gh.repo(repo);
			// Even an error payload may contain the value. Don't forward server text.
			const row = await gh.rest("GET", `repos/${full}/${scope}/variables/${name}`).catch((error) => {
				throw new GitHubError(error instanceof GitHubError ? error.kind : "network", "variable metadata unavailable");
			});
			if (typeof row?.name !== "string" || row.name.toLowerCase() !== name.toLowerCase() ||
				[row.created_at, row.updated_at].some((v) => v != null && typeof v !== "string")) throw new GitHubError("invalid_response", "unexpected variable");
			return { repo: full, name: row.name, environment, created: row.created_at, updated: row.updated_at };
		},
	},
};

function gistPath(id) {
	if (typeof id !== "string" || !/^[0-9a-f]+$/i.test(id)) usage("expected a hexadecimal gist ID");
	return `gists/${id}`;
}
function publishable(text) {
	if (text && redact(text) !== text) usage("remove credentials before publishing");
	return text;
}
function filename(name) {
	if (!name?.trim() || /[\\/\p{Cc}]/u.test(name) || /^\.{1,2}$/.test(name) || Object.hasOwn(Object.prototype, name)) usage("expected a single gist filename");
	return publishable(name);
}
async function saveGist(gh, method, path, body) {
	const row = await gh.rest(method, path, { body });
	if (typeof row?.id !== "string" || !/^[0-9a-f]+$/i.test(row.id)) throw new GitHubError("invalid_response", "missing gist ID");
	return { id: row.id, url: `https://gist.github.com/${row.id}` };
}
function fileChange({ filename: file, body, description }) {
	publishable(description);
	if (body === undefined && file === undefined) {
		if (description === undefined) usage("give a description or a filename and body");
		return { description };
	}
	if (!body?.trim()) usage("expected nonempty file content");
	return { description, files: { [filename(file)]: { content: publishable(body) } } };
}

const gist = {
	create: write("Create an unlisted single-file gist (anyone with the link can read it)", { filename: "text!", body: "text!", description: "text" }, async (gh, args) =>
		saveGist(gh, "POST", "gists", { public: false, ...fileChange(args) })),
	edit: write("Change a gist description or write one file without changing visibility", { id: "text!", filename: "text", body: "text", description: "text" }, async (gh, args) =>
		saveGist(gh, "PATCH", gistPath(args.id), fileChange(args))),
	rename: write("Rename one gist file", { id: "text!", from: "text!", to: "text!" }, async (gh, { id, from, to }) => {
		if (from === to) usage("give a different filename");
		return saveGist(gh, "PATCH", gistPath(id), { files: { [filename(from)]: { filename: filename(to) } } });
	}),
	delete: write("Delete a gist; repeat its ID with --confirm", { id: "text!", confirm: "text!" }, async (gh, args) => {
		confirm(args.id, args.confirm);
		await gh.rest("DELETE", gistPath(args.id));
		return { id: args.id, deleted: true };
	}),
	clone: {
		about: "Read-only clone plan; no Git invocation or local files", readOnly: true, options: { id: "text!" },
		async run(gh, { id }) {
			const row = await gh.rest("GET", gistPath(id));
			if (row?.id !== id) throw new GitHubError("invalid_response", "unexpected gist ID");
			return { id, cloneUrl: `https://gist.github.com/${id}.git` };
		},
	},
};

function spacePath(name) {
	if (typeof name !== "string" || !/^[a-z0-9][a-z0-9-]*$/i.test(name)) usage("invalid codespace name");
	return `user/codespaces/${name}`;
}
const codespace = {
	edit: write("Change only the codespace display name", { name: "text!", "display-name": "text!" }, async (gh, { name, displayName }) => {
		if (!displayName.trim()) usage("expected a display name");
		await gh.rest("PATCH", spacePath(name), { body: { display_name: publishable(displayName) } });
		return { name, edited: true };
	}),
	stop: write("Request a stop for one codespace", { name: "text!" }, async (gh, { name }) => {
		await gh.rest("POST", `${spacePath(name)}/stop`);
		return { name, stopRequested: true };
	}),
	delete: write("Delete a codespace including local work; repeat its name with --confirm", { name: "text!", confirm: "text!" }, async (gh, args) => {
		confirm(args.name, args.confirm);
		await gh.rest("DELETE", spacePath(args.name));
		return { name: args.name, deletionRequested: true };
	}),
};

export const miscMore = {
	gist, variable, codespace,
	comment: { delete: removeById("issue or PR conversation comment", "issues/comments") },
	cache: { delete: removeById("Actions cache", "actions/caches") },
};
