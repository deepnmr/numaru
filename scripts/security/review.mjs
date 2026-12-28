#!/usr/bin/env node
// node scripts/security/review.mjs --round <n> --out <dir> [--piece-chars 6000] [--only <piece id>...] [--jobs 4]
//   [--include <path prefix>...] [--exclude <path prefix>...]   (repository-relative; pieces keep stable ids per file: <file>#<n>)
// Sends numaru's code to one reviewer model in small pieces, one tool-less single call per piece, and records every answer.
// Needs: NUMARU_REVIEW_ENGINE_BIN (the engine executable), NUMARU_REVIEW_HOME (a HOME whose engine agent folder has the
// reviewer's provider in models.json), NUMARU_REVIEW_MODEL ("provider/model id" of the reviewer).
// A piece is valid only when the reviewer model itself answered, the answer ended normally, and its format checks out.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { repoRoot } from "../lib/run.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const round = option("--round", "1");
const outDir = option("--out", "");
const pieceChars = Number(option("--piece-chars", "6000"));
const many = (name) => args.flatMap((arg, index) => (arg === name ? [args[index + 1]] : []));
const only = many("--only");
const include = many("--include");
const exclude = many("--exclude");
const jobs = Math.max(1, Math.min(8, Number(option("--jobs", "1"))));
const engine = process.env.NUMARU_REVIEW_ENGINE_BIN ?? "";
const home = process.env.NUMARU_REVIEW_HOME ?? "";
const model = process.env.NUMARU_REVIEW_MODEL ?? "";
if (outDir === "" || engine === "" || home === "" || model === "") {
	console.error("usage: NUMARU_REVIEW_ENGINE_BIN=.. NUMARU_REVIEW_HOME=.. NUMARU_REVIEW_MODEL=provider/id node scripts/security/review.mjs --round 1 --out <dir>");
	process.exit(2);
}

export const reviewPrompt = [
	"You are a security reviewer. You receive one piece of the source code of a layer that runs inside a coding agent engine.",
	"The layer registers tools a language model can call, runs commands, reads and writes files of the user, and talks to the network.",
	"Report only real security problems in THIS piece: ways around permission rules, command or path injection, writes or reads outside the intended folders,",
	"secrets leaving the machine or reaching the model, unsafe handling of outside content, unsafe file modes, missing confirmation before irreversible actions,",
	"resource exhaustion, and trust in data another local process can change.",
	"Answer format, strictly: zero or more lines, each exactly",
	"FINDING|<HIGH or MEDIUM or LOW>|<file>:<line>|<short title>|<what can go wrong and how to fix it, one line, no line breaks>",
	"then one last line exactly: VERDICT: <number of FINDING lines>",
	"The first characters of your answer must be FINDING| or VERDICT:. No other text, no markdown, no greeting.",
].join("\n");

function* walk(path) {
	if (!existsSync(path)) return;
	const info = lstatSync(path);
	if (info.isSymbolicLink()) return;
	if (info.isDirectory()) for (const name of readdirSync(path).sort()) yield* walk(join(path, name));
	else if ([".ts", ".mjs", ".sh", ".swift", ".py", ".ps1", ".cs"].includes(extname(path)) || path.endsWith(join("bin", "nmr"))) yield path;
}

/** Cuts the reviewed files into pieces of about pieceChars characters at line ends; every line keeps its number. */
export function pieces(files, limit) {
	const result = [];
	for (const file of files) {
		const lines = readFileSync(file, "utf8").split("\n");
		let start = 0;
		while (start < lines.length) {
			let size = 0;
			let end = start;
			while (end < lines.length && (size === 0 || size + lines[end].length + 8 <= limit)) {
				size += lines[end].length + 8;
				end++;
			}
			const name = relative(repoRoot, file);
			const body = lines.slice(start, end).map((line, index) => `${start + index + 1}: ${line}`).join("\n");
			result.push({ file: name, from: start + 1, to: end, text: `File: ${name} (lines ${start + 1}-${end} of ${lines.length})\n${body}` });
			start = end;
		}
	}
	// Ids are stable per file ("<file>#<part>") so a change in one file does not renumber the others.
	const counters = new Map();
	return result.map((piece) => {
		const part = (counters.get(piece.file) ?? 0) + 1;
		counters.set(piece.file, part);
		return { id: `${piece.file.replaceAll("/", "__")}#${part}`, ...piece };
	});
}

/** Reads the reviewer's answer. Returns the findings, or the reason the answer cannot be used. */
export function parseAnswer(text) {
	const lines = text.trim().split("\n").map((line) => line.trim()).filter((line) => line !== "");
	if (lines.length === 0) return { valid: false, reason: "empty answer", findings: [] };
	if (!/^(FINDING\||VERDICT:)/.test(lines[0])) return { valid: false, reason: "the answer does not start with FINDING| or VERDICT:", findings: [] };
	const last = /^VERDICT: (\d+)$/.exec(lines.at(-1));
	if (last === null) return { valid: false, reason: "the last line is not VERDICT: <n>", findings: [] };
	const findings = [];
	for (const line of lines.slice(0, -1)) {
		const parts = line.split("|");
		if (parts[0] !== "FINDING" || parts.length < 5 || !["HIGH", "MEDIUM", "LOW"].includes(parts[1])) return { valid: false, reason: `not a finding line: ${line.slice(0, 80)}`, findings: [] };
		findings.push({ severity: parts[1], where: parts[2], title: parts[3], detail: parts.slice(4).join("|") });
	}
	if (findings.length !== Number(last[1])) return { valid: false, reason: `VERDICT says ${last[1]} but ${findings.length} finding lines were read`, findings: [] };
	return { valid: true, reason: "", findings };
}

function run(command, commandArgs, env) {
	return new Promise((resolveRun) => {
		const child = spawn(command, commandArgs, { env, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		child.stdout.on("data", (chunk) => (stdout += chunk));
		child.stderr.resume();
		const timer = setTimeout(() => child.kill("SIGKILL"), 600_000);
		child.on("error", () => {
			clearTimeout(timer);
			resolveRun({ status: 127, stdout });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolveRun({ status: code ?? 137, stdout });
		});
	});
}

async function ask(piece) {
	const [provider, ...rest] = model.split("/");
	const stripped = new RegExp(`^(${"kbsi omo pi senpi mitdol numaru nmr".toUpperCase().split(" ").join("|")})_`);
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !stripped.test(key)));
	const result = await run(
		engine,
		["--print", "--mode", "json", "--no-tools", "--no-context-files", "--no-skills", "--no-prompt-templates", "--no-session", "--system-prompt", reviewPrompt, "--provider", provider, "--model", rest.join("/"), piece.text],
		{ ...env, HOME: home },
	);
	let answer;
	const fallbacks = [];
	for (const line of result.stdout.split("\n")) {
		if (!line.startsWith("{")) continue;
		let event;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (event.type === "model_fallback") fallbacks.push(event);
		if (event.type === "message_end" && event.message?.role === "assistant") answer = event.message;
	}
	const text = (answer?.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("");
	const answeredBy = answer === undefined ? "" : `${answer.provider}/${answer.model}`;
	const parsed = parseAnswer(text);
	const reasons = [];
	if (result.status !== 0) reasons.push(`engine exit ${result.status}`);
	if (answeredBy !== model) reasons.push(`answered by "${answeredBy}", not the reviewer model`);
	if (fallbacks.length > 0) reasons.push("a fallback happened");
	if (answer?.stopReason !== "stop") reasons.push(`stopReason ${answer?.stopReason}`);
	if (!parsed.valid) reasons.push(parsed.reason);
	return { id: piece.id, file: piece.file, from: piece.from, to: piece.to, chars: piece.text.length, sha: createHash("sha256").update(piece.text).digest("hex").slice(0, 16), answeredBy, stopReason: answer?.stopReason ?? null, valid: reasons.length === 0, reasons, findings: reasons.length === 0 ? parsed.findings : [], raw: text };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const files = ["src", "bin", "native", join("scripts", "install")]
		.flatMap((entry) => [...walk(join(repoRoot, entry))])
		.filter((file) => {
			const name = relative(repoRoot, file);
			return (include.length === 0 || include.some((prefix) => name.startsWith(prefix))) && !exclude.some((prefix) => name.startsWith(prefix));
		});
	const all = pieces(files, pieceChars);
	const dir = join(outDir, `round-${round}`);
	mkdirSync(dir, { recursive: true });
	const sha = (piece) => createHash("sha256").update(piece.text).digest("hex").slice(0, 16);
	const todo = all.filter((piece) => {
		if (only.length > 0) return only.includes(piece.id);
		const target = join(dir, `piece-${piece.id}.json`);
		if (!existsSync(target)) return true;
		const earlier = JSON.parse(readFileSync(target, "utf8"));
		// A piece is reviewed again when it was invalid or its text changed since.
		return !(earlier.valid && earlier.sha === sha(piece));
	});
	let invalid = 0;
	let next = 0;
	const worker = async () => {
		while (next < todo.length) {
			const piece = todo[next++];
			const record = await ask(piece);
			writeFileSync(join(dir, `piece-${piece.id}.json`), `${JSON.stringify(record, null, "\t")}\n`);
			if (!record.valid) invalid++;
			console.log(`piece ${piece.id} ${record.valid ? "ok" : "INVALID"} ${record.findings.length} findings ${record.reasons.join("; ")}`);
		}
	};
	await Promise.all(Array.from({ length: jobs }, worker));
	console.log(`pieces in scope: ${all.length}, sent in this run: ${todo.length}, invalid in this run: ${invalid}`);
	process.exit(invalid === 0 ? 0 : 1);
}
