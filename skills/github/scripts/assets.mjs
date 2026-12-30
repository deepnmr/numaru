import { randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { link, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { apiAddress, GitHubError, tokenSource } from "./wire.mjs";

function usage(message) {
	throw new GitHubError("usage", message);
}

function remove(resource, kind) {
	return {
		about: `Delete one ${kind} by ID; repeat the ID with --confirm`, number: true, options: { confirm: "number!" },
		async run(gh, { repo, number, confirm }) {
			if (confirm !== number) usage(`confirm the ${kind} ID`);
			const { full } = await gh.repo(repo);
			await gh.rest("DELETE", `repos/${full}/${resource}/${number}`);
			return { repo: full, id: number, deleted: true };
		},
	};
}

function toggle(on, off) {
	if (on && off) usage("choose only one of --draft/--publish and one of --prerelease/--stable");
	return on ? true : off ? false : undefined;
}

const edit = {
	about: "Edit a release by ID without changing unspecified fields", number: true,
	options: { tag: "text", title: "text", notes: "text", target: "text", draft: "flag", publish: "flag", prerelease: "flag", stable: "flag" },
	async run(gh, { repo, number, tag, title, notes, target, draft, publish, prerelease, stable }) {
		const body = { tag_name: tag, name: title, body: notes, target_commitish: target, draft: toggle(draft, publish), prerelease: toggle(prerelease, stable) };
		if (Object.values(body).every(value => value === undefined)) usage("specify a release change");
		const { full } = await gh.repo(repo);
		const result = await gh.rest("PATCH", `repos/${full}/releases/${number}`, { body });
		return { id: result.id, tag: result.tag_name, draft: result.draft, prerelease: result.prerelease, url: result.html_url };
	},
};

const notes = {
	about: "Generate release notes without publishing", readOnly: true, options: { tag: "text!", target: "text", "previous-tag": "text" },
	async run(gh, { repo, tag, target, previousTag }) {
		const { full } = await gh.repo(repo);
		const result = await gh.rest("POST", `repos/${full}/releases/generate-notes`, {
			body: { tag_name: tag, target_commitish: target, previous_tag_name: previousTag },
		});
		return { name: result.name, body: result.body };
	},
};

// wire.download decodes logs as text. Keep binary requests CLI-only and never trust a response-provided upload URL.
const api = "https://api.github.com/";
const binary = "application/octet-stream";
function storage(location, base) {
	const url = location && URL.parse(location);
	const allowed = url && (base === api
		? url.protocol === "https:" && /\.(githubusercontent\.com|blob\.core\.windows\.net)$/.test(url.hostname)
		: ["http:", "https:"].includes(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
	if (!allowed || url.username || url.password) throw new GitHubError("invalid_response", "unsafe download redirect");
	return url;
}

async function transfer(path, upload) {
	const base = apiAddress();
	const url = new URL(path, upload && base === api ? "https://uploads.github.com/" : base);
	if (upload) url.searchParams.set("name", upload.name);
	const { token } = await tokenSource().get();
	const options = { redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(600_000) };
	const headers = { authorization: `Bearer ${token}`, "user-agent": "numaru-github", accept: upload ? "application/vnd.github+json" : binary };
	if (upload) headers["content-type"] = binary;
	try {
		let response = await fetch(url, { ...options, method: upload ? "POST" : "GET", body: upload?.file, headers });
		if (!upload && [301, 302, 303, 307, 308].includes(response.status)) {
			await response.body?.cancel();
			response = await fetch(storage(response.headers.get("location"), base), options);
		}
		if (response.status !== (upload ? 201 : 200) && !(upload && response.status === 200)) {
			await response.body?.cancel();
			const kind = ({ 401: "auth", 403: "forbidden", 404: "not_found", 409: "conflict", 422: "invalid" })[response.status];
			throw new GitHubError(kind ?? (response.status >= 500 ? "server" : response.status < 400 ? "moved" : "http"), `transfer answered ${response.status}`);
		}
		if (!upload) return response.body;
		const { id, size } = await response.json();
		return { id, size };
	} catch (error) {
		if (error instanceof GitHubError) throw error;
		throw new GitHubError("network", "binary transfer failed", upload ? "check the release before retrying" : "check the connection");
	}
}

// Publish only a complete file. link is atomic and fails even for an existing dangling symlink.
async function save(stream, output) {
	const temporary = join(dirname(output), `.github-${randomUUID()}`);
	const file = createWriteStream(temporary, { flags: "wx", mode: 0o600 });
	let opened = false;
	file.once("open", () => { opened = true; });
	try {
		await pipeline(stream, file);
		await link(temporary, output);
		return { output, size: file.bytesWritten };
	} catch (error) {
		if (error.code === "EEXIST") throw new GitHubError("conflict", "output already exists");
		throw new GitHubError("io", "could not save download");
	} finally {
		if (opened) await unlink(temporary);
	}
}

function download(kind, path) {
	return {
		about: `Download one ${kind} by ID to a new file`, cliOnly: true, number: true, options: { output: "text!" },
		async run(gh, { repo, number, output }) {
			const { full } = await gh.repo(repo);
			return save(await transfer(`repos/${full}/${path(number)}`), output);
		},
	};
}

const upload = {
	about: "Upload one new asset by release ID", cliOnly: true, number: true, options: { file: "text!", name: "text" },
	async run(gh, { repo, number, file, name = basename(file) }) {
		if (!name.trim() || /[\\/\p{Cc}]/u.test(name)) usage("give an asset name, not a path");
		const { full } = await gh.repo(repo);
		return transfer(`repos/${full}/releases/${number}/assets`, { file: await openAsBlob(file), name });
	},
};

export const assets = {
	release: {
		edit, notes, upload,
		delete: remove("releases", "release"),
		"delete-asset": remove("releases/assets", "release asset"),
		download: download("release asset", id => `releases/assets/${id}`),
	},
	run: {
		delete: remove("actions/runs", "workflow run"),
		download: download("artifact ZIP", id => `actions/artifacts/${id}/zip`),
	},
};
