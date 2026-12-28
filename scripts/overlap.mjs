#!/usr/bin/env node
// node scripts/overlap.mjs [--check] [--out <file>]
// Compares numaru's own text (source, agent definitions, skills, bin, docs that reach users) with reference trees.
// Reference trees come from NUMARU_OVERLAP_REFS (folders joined by the path-list separator); none are named here.
// Two measures:
//   1. runs of 8 or more consecutive identical lines (after trimming and collapsing spaces; trivial lines dropped)
//   2. identical prose sentences of 40 or more characters
// Folders whose name is in NUMARU_OVERLAP_SKIP (comma separated) are never opened, in addition to the built-in skips.
// The script first proves it can detect a copy: it plants lines of a reference file and expects hits.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, extname, join, relative, resolve } from "node:path";
import { repoRoot } from "./lib/run.mjs";

const RUN = 8;
const SENTENCE = 40;
const textExtensions = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".md", ".mdx", ".txt", ".json", ".yaml", ".yml", ".sh", ".rs", ".swift", ".toml", ".py", ".ps1", ".cs", ".c"]);
const excluded = (name) => /bunshin|omo-relay-daemon/i.test(name) || skipNames.has(name);
const skipNames = new Set(["node_modules", ".git", "dist", "build", "coverage", ".artifacts", "target", ...(process.env.NUMARU_OVERLAP_SKIP ?? "").split(",").filter((name) => name !== "")]);
const ownRoots = ["src", "agents", "skills", "bin", "native", "README.md", "docs/SCREEN-DESIGN.md", "docs/BROWSER-ATTACH.md", "docs/INSTALL.md", "docs/UPPER-LAYER.md", "docs/CONFIG.md", "docs/SURFACE.md"];

function* walk(path) {
	let info;
	try {
		info = lstatSync(path);
	} catch {
		return;
	}
	if (info.isSymbolicLink()) return;
	if (info.isDirectory()) {
		for (const name of readdirSync(path).sort()) {
			if (excluded(name)) continue;
			yield* walk(join(path, name));
		}
	} else if (info.isFile() && (textExtensions.has(extname(path)) || path === join(repoRoot, "bin", "nmr")) && info.size <= 2_000_000) {
		yield path;
	}
}

const normalize = (line) => line.trim().replace(/\s+/g, " ");
/** Lines that say something: long enough and not only brackets, imports or separators. */
function meaningfulLines(text) {
	const lines = [];
	for (const raw of text.split("\n")) {
		const line = normalize(raw);
		if (line.length < 16) continue;
		if (/^(import |export \* from|[\])}>,;|\-=*#/ ]+$|\/\/ ?[-=]+$)/.test(line)) continue;
		lines.push(line);
	}
	return lines;
}
function sentences(text) {
	const found = [];
	for (const piece of text.split(/(?<=[.!?:])\s+|\n+/)) {
		const sentence = normalize(piece).toLowerCase();
		if (sentence.length >= SENTENCE && /[a-z가-힣]/.test(sentence) && sentence.split(" ").length >= 6 && !/[{}();=]|=>/.test(sentence)) found.push(sentence);
	}
	return found;
}
const digest = (value) => createHash("sha1").update(value).digest("base64").slice(0, 14);
function windows(lines) {
	const result = [];
	for (let index = 0; index + RUN <= lines.length; index++) result.push(digest(lines.slice(index, index + RUN).join("\n")));
	return result;
}

const refs = (process.env.NUMARU_OVERLAP_REFS ?? "").split(delimiter).filter((dir) => dir !== "").map((dir) => resolve(dir));
const args = process.argv.slice(2);
if (refs.length === 0 || refs.some((dir) => !existsSync(dir))) {
	console.error("overlap: NUMARU_OVERLAP_REFS must list existing reference folders");
	process.exit(2);
}

/** Files of a reference tree: the tracked files when it is a git checkout (build output and nested checkouts stay out), else a walk. */
function* referenceFiles(root) {
	if (!existsSync(join(root, ".git"))) {
		yield* walk(root);
		return;
	}
	const tracked = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0");
	for (const name of tracked) {
		if (name === "" || !textExtensions.has(extname(name)) || name.split("/").some(excluded)) continue;
		const file = join(root, name);
		try {
			const info = lstatSync(file);
			if (info.isFile() && info.size <= 2_000_000) yield file;
		} catch {
			// a tracked file that is not on disk has nothing to compare
		}
	}
}

const refWindows = new Map();
const refSentences = new Map();
let refFiles = 0;
let omoFiles = 0;
let controlLines;
for (const root of refs) {
	for (const file of referenceFiles(root)) {
		refFiles++;
		if (relative(root, file).startsWith("packages/omo-opencode/")) omoFiles++;
		const text = readFileSync(file, "utf8");
		const lines = meaningfulLines(text);
		if (controlLines === undefined && lines.length >= 40 && extname(file) === ".ts") controlLines = lines.slice(5, 25);
		const label = `${relative(root, file)}`;
		for (const window of windows(lines)) if (!refWindows.has(window)) refWindows.set(window, label);
		if ([".md", ".mdx", ".txt"].includes(extname(file))) for (const sentence of sentences(text)) if (!refSentences.has(sentence)) refSentences.set(sentence, label);
	}
}

function compare(name, text) {
	const hits = [];
	const lines = meaningfulLines(text);
	windows(lines).forEach((window, index) => {
		const source = refWindows.get(window);
		if (source !== undefined) hits.push({ kind: "lines", file: name, at: index, reference: source, sample: lines[index] });
	});
	for (const sentence of sentences(text)) {
		const source = refSentences.get(sentence);
		if (source !== undefined) hits.push({ kind: "sentence", file: name, reference: source, sample: sentence });
	}
	return hits;
}

const control = controlLines === undefined ? [] : compare("(control)", controlLines.join("\n"));
const ownFiles = ownRoots.flatMap((entry) => [...walk(join(repoRoot, entry))]);
const hits = ownFiles.flatMap((file) => compare(relative(repoRoot, file), readFileSync(file, "utf8")));
const report = {
	referenceTrees: refs.length,
	referenceFiles: refFiles,
	omoFiles,
	referenceWindows: refWindows.size,
	referenceSentences: refSentences.size,
	ownFiles: ownFiles.length,
	controlDetected: control.length > 0,
	lineRunHits: hits.filter((hit) => hit.kind === "lines").length,
	sentenceHits: hits.filter((hit) => hit.kind === "sentence").length,
	hits: hits.slice(0, 200),
};
const outIndex = args.indexOf("--out");
if (outIndex >= 0) writeFileSync(args[outIndex + 1], `${JSON.stringify(report, null, "\t")}\n`);
console.log(JSON.stringify({ ...report, hits: report.hits.slice(0, 5) }));
if (args.includes("--check")) {
	if (!report.controlDetected) {
		console.error("overlap: the control copy was not detected, so the comparison proves nothing");
		process.exit(2);
	}
	if (report.ownFiles === 0 || report.referenceFiles === 0) process.exit(2);
	process.exit(hits.length === 0 ? 0 : 1);
}
