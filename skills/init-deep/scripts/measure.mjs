#!/usr/bin/env node
// Measures a repository and cuts it into portions for scanners and writers.
//   node measure.mjs [--max-depth 3] [--max-nodes 64] [--chunk-kb 400]
// 400 KB of source are about 100,000 tokens: what one helper can read and still write its report.
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { "max-depth": { type: "string", default: "3" }, "max-nodes": { type: "string", default: "64" }, "chunk-kb": { type: "string", default: "400" } } });
const number = (name) => {
	const value = Number(values[name]);
	if (!Number.isInteger(value) || value < 1) {
		console.error(`--${name} needs a whole number above 0`);
		process.exit(1);
	}
	return value;
};
const [maxDepth, maxNodes, chunkBytes] = [number("max-depth"), number("max-nodes"), number("chunk-kb") * 1024];
/** More reports than this do not fit beside the code one writer has to look at. */
const reportsPerWriter = 12;
const leastForGraph = 4;

const leftOut = new Set("node_modules .git dist build out vendor target coverage third_party .next __pycache__ .venv".split(" "));
const generated = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|composer\.lock|go\.sum)$|\.min\.(?:js|css)$|\.map$|\.snap$/;

let root;
try {
	root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
	console.error("This folder is not in a git repository.");
	process.exit(1);
}
const isText = (path) => {
	const fd = openSync(path, "r");
	try {
		const head = Buffer.alloc(8000);
		return !head.subarray(0, readSync(fd, head, 0, head.length, 0)).includes(0);
	} finally {
		closeSync(fd);
	}
};

const folder = (path) => ({ path, own: 0, files: 0, total: 0, children: new Map() });
const top = folder(".");
const existing = [];
for (const file of execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0").filter(Boolean)) {
	const parts = file.split("/");
	const path = join(root, file);
	if (parts.some((part) => leftOut.has(part)) || !existsSync(path)) continue;
	const info = lstatSync(path);
	if (!info.isFile()) continue;
	if (["AGENTS.md", "CLAUDE.md"].includes(basename(file))) existing.push(file);
	if (generated.test(file) || !isText(path)) continue;
	let at = top;
	top.total += info.size;
	for (const part of parts.slice(0, -1)) {
		if (!at.children.has(part)) at.children.set(part, folder(posix.join(at.path, part)));
		at = at.children.get(part);
		at.total += info.size;
	}
	at.own += info.size;
	at.files++;
}

/** Whole folders where they fit; a folder that is too large is taken apart into its own files and its children. */
function pieces(at) {
	if (at.total <= chunkBytes) return [{ dir: at.path, bytes: at.total, whole: true }];
	const children = [...at.children.values()].flatMap(pieces);
	return at.files > 0 ? [{ dir: at.path, bytes: at.own, whole: false }, ...children] : children;
}
const chunks = [];
for (const piece of top.total === 0 ? [] : pieces(top)) {
	const last = chunks.at(-1);
	if (last && last.bytes + piece.bytes <= chunkBytes) {
		last.bytes += piece.bytes;
		last.parts.push(piece);
	} else chunks.push({ id: `c${String(chunks.length + 1).padStart(2, "0")}`, bytes: piece.bytes, parts: [piece] });
}
const describe = ({ dir, whole }) => (whole ? `${dir}/**` : `${dir}/* (only the files directly in it)`);
const writers = [];
for (let index = 0; index < chunks.length; index += reportsPerWriter) {
	const share = chunks.slice(index, index + reportsPerWriter);
	writers.push({ id: `w${writers.length + 1}`, chunks: share.map(({ id }) => id), owns: share.flatMap(({ parts }) => parts.map(describe)) });
}
const nodes = chunks.length + writers.length + 2;
console.log(
	JSON.stringify(
		{
			root,
			sourceBytes: top.total,
			maxDepth,
			route: chunks.length < leastForGraph ? "inline" : nodes > maxNodes ? "too-large" : "graph",
			scanners: chunks.length,
			writers: writers.length,
			nodes,
			existing,
			chunks: chunks.map(({ id, bytes, parts }) => ({ id, bytes, dirs: parts.map(describe), ...(bytes > chunkBytes ? { note: "one folder with more files than one helper can read; tell it to sample" } : {}) })),
			writerPlan: writers,
		},
		null,
		1,
	),
);
