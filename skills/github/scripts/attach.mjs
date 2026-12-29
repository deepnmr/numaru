// Pictures for a pull request without a browser: one commit on a ref outside every branch and tag, named by content, and
// Markdown that shows each picture by the address of that commit.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { GitHubError } from "./wire.mjs";

const MiB = 1024 * 1024;
export const limits = { files: 10, each: 10 * MiB, all: 25 * MiB };

/** The picture type from the first bytes; the name of a file proves nothing. */
export function kindOf(bytes) {
	const starts = (...values) => values.every((value, index) => bytes[index] === value);
	if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
	if (starts(0xff, 0xd8, 0xff)) return "jpg";
	if (bytes.subarray(0, 6).toString("latin1").match(/^GIF8[79]a$/)) return "gif";
	if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
	return undefined;
}

export async function prAttach(gh, { repo, number, file = [], alt = [], ref, appendToBody }, read = readFileSync) {
	const refuse = (message) => {
		throw new GitHubError("usage", message, `PNG, JPEG, GIF or WebP; at most ${limits.files} files, 10 MiB each and 25 MiB together`);
	};
	if (file.length === 0) refuse("--file is missing");
	if (file.length > limits.files) refuse(`${file.length} files; at most ${limits.files}`);
	if (alt.length > file.length) refuse("more --alt than --file");
	let total = 0;
	const pictures = file.map((path, index) => {
		if (!statSync(path, { throwIfNoEntry: false })?.isFile()) refuse(`${path} is no file`);
		const bytes = read(path);
		const kind = kindOf(bytes);
		if (!kind) refuse(`${path} is no picture`);
		if (bytes.length > limits.each) refuse(`${path} has more than 10 MiB`);
		total += bytes.length;
		const digest = createHash("sha256").update(bytes).digest("hex");
		return { bytes, kind, alt: alt[index] ?? basename(path), path: `pr-${number}/${digest.slice(0, 32)}.${kind}` };
	});
	if (total > limits.all) refuse("the files have more than 25 MiB together");
	const place = await gh.repo(repo);
	const name = (ref ?? `refs/pr-assets/${number}`).replace(/^refs\//, "");
	if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(name) || /^(?:heads|tags)\//.test(name)) refuse("--ref must lie outside refs/heads and refs/tags");
	let parent;
	try {
		parent = (await gh.rest("GET", `repos/${place.full}/git/ref/${name}`)).object.sha;
	} catch (error) {
		if (error.kind !== "not_found") throw error;
	}
	const base = parent ? (await gh.rest("GET", `repos/${place.full}/git/commits/${parent}`)).tree.sha : undefined;
	const tree = [];
	for (const picture of pictures) {
		const blob = await gh.rest("POST", `repos/${place.full}/git/blobs`, { body: { content: picture.bytes.toString("base64"), encoding: "base64" } });
		tree.push({ path: picture.path, mode: "100644", type: "blob", sha: blob.sha });
	}
	const made = await gh.rest("POST", `repos/${place.full}/git/trees`, { body: { tree, ...(base ? { base_tree: base } : {}) } });
	const commit = await gh.rest("POST", `repos/${place.full}/git/commits`, { body: { message: `Pictures for #${number}`, tree: made.sha, parents: parent ? [parent] : [] } });
	if (parent) await gh.rest("PATCH", `repos/${place.full}/git/refs/${name}`, { body: { sha: commit.sha, force: false } });
	else await gh.rest("POST", `repos/${place.full}/git/refs`, { body: { ref: `refs/${name}`, sha: commit.sha } });
	const urls = pictures.map((picture) => `https://github.com/${place.full}/raw/${commit.sha}/${picture.path}`);
	const markdown = pictures.map((picture, index) => `![${picture.alt.replace(/[[\]]/g, "")}](${urls[index]})`).join("\n");
	if (appendToBody) {
		const pull = await gh.rest("GET", `repos/${place.full}/pulls/${number}`);
		await gh.rest("PATCH", `repos/${place.full}/pulls/${number}`, { body: { body: [pull.body, markdown].filter(Boolean).join("\n\n") } });
	}
	return { repo: place.full, number, ref: `refs/${name}`, commit: commit.sha, urls, markdown, appended: appendToBody === true };
}
