#!/usr/bin/env node
// Structural search and rewrite with ast-grep. Checks a pattern before it runs, writes in two passes,
// finds the real program (and not the setgroups command that shares the name sg), installs it only into numaru's folder.
//   node sg.mjs <search|replace|scan|test|new|validate|langs|doctor|install> ...   (node sg.mjs --help)
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const helperVersion = "1.0.0";
const pinned = "0.45.0";
const windows = process.platform === "win32";
const exe = windows ? ".exe" : "";
const skillDir = dirname(dirname(fileURLToPath(import.meta.url)));
const ownFolder = join(process.env.NUMARU_HOME || join(homedir(), ".numaru"), "ast-grep");
const releases = process.env.NUMARU_AST_GREP_RELEASES || "https://github.com/ast-grep/ast-grep/releases/download";

const languages = {
	bash: ".bash .sh .zsh",
	c: ".c .h",
	cpp: ".cc .cpp .cxx .hpp .hxx",
	csharp: ".cs",
	css: ".css",
	elixir: ".ex .exs",
	go: ".go",
	haskell: ".hs",
	html: ".html .htm",
	java: ".java",
	javascript: ".js .jsx .cjs .mjs",
	json: ".json",
	kotlin: ".kt .kts",
	lua: ".lua",
	nix: ".nix",
	php: ".php",
	python: ".py .pyi",
	ruby: ".rb",
	rust: ".rs",
	scala: ".scala",
	solidity: ".sol",
	swift: ".swift",
	typescript: ".ts .cts .mts",
	tsx: ".tsx",
	yaml: ".yml .yaml",
};
const shortNames = {
	js: "javascript", jsx: "javascript", ts: "typescript", py: "python", py3: "python", rb: "ruby", rs: "rust", kt: "kotlin",
	ex: "elixir", hs: "haskell", sh: "bash", zsh: "bash", cc: "cpp", "c++": "cpp", cxx: "cpp", cs: "csharp", yml: "yaml",
	sol: "solidity", golang: "go",
};

let quiet = false;
let timeoutSeconds = 300;
const say = (text) => quiet || process.stderr.write(`[sg.mjs] ${text}\n`);
const complain = (text) => process.stderr.write(`[sg.mjs] error: ${text}\n`);
class Exit extends Error {
	constructor(code, text) {
		super(text ?? "");
		this.code = code;
	}
}

const canonical = (lang) => (lang ? (shortNames[lang.toLowerCase()] ?? lang.toLowerCase()) : undefined);
function language(lang) {
	const name = canonical(lang);
	if (name !== undefined && !(name in languages)) throw new Exit(1, `unknown language "${lang}"; node sg.mjs langs lists them`);
	return name;
}

/** What makes a pattern fail before ast-grep sees it. An empty list means it looks like code. */
export function problems(pattern, lang) {
	const found = [];
	if (/\\[wdsb]/.test(pattern)) found.push("\\w, \\d, \\s and \\b belong to regular expressions. One node of any kind is $NAME; for text use rg.");
	if (/(?<!\$)\.[*+]/.test(pattern)) found.push(".* and .+ are regular expression wildcards. Between pieces of code $$$ stands for any number of nodes, $NAME for one.");
	if (/\[\^|\[[^\]\s]*[A-Za-z0-9]-[A-Za-z0-9][^\]\s]*\]/.test(pattern)) found.push("A character class such as [a-z] has no counterpart in a syntax tree. Use rg for patterns over characters.");
	const outsideStrings = pattern.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "");
	if (/\w\s*\|\s*\w/.test(outsideStrings) && !outsideStrings.includes("||")) found.push("A | between alternatives is regular expression syntax; in code it is a bitwise or. Search once for each alternative, or use rg.");
	const name = canonical(lang);
	if (name === "python" && /^\s*(def|class)\s+\$?\w+[^:]*:\s*$/m.test(pattern)) found.push("A Python def or class pattern must not end in ':'. Write 'def $F($$$)' or 'class $C($$$)'.");
	if (["javascript", "typescript", "tsx"].includes(name) && /^\s*(async\s+)?function\s+\$?\w+\s*$/.test(pattern)) found.push("A function needs its parameters and body to parse: 'function $NAME($$$) { $$$ }'.");
	if (name === "go" && /^\s*func\s+\$?\w+\s*$/.test(pattern)) found.push("A Go func needs parameters and body: 'func $NAME($$$) { $$$ }'.");
	if (name === "rust" && /^\s*fn\s+\$?\w+\s*$/.test(pattern)) found.push("A Rust fn needs parameters, return type and body: 'fn $NAME($$$) -> $RET { $$$ }', or '-> ()' for unit.");
	return found;
}

function runnable(path) {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}
const onPath = (name) => (process.env.PATH ?? "").split(delimiter).filter((dir) => isAbsolute(dir)).map((dir) => join(dir, name + exe)).find(runnable);
/** sg is also the setgroups command of util-linux; only a program that names itself ast-grep counts. */
function isAstGrep(path) {
	const done = spawnSync(path, ["--version"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] });
	return done.status === 0 && /ast-grep/i.test(`${done.stdout}${done.stderr}`);
}
export function candidates() {
	return [
		["NUMARU_AST_GREP", process.env.NUMARU_AST_GREP],
		["numaru folder", join(ownFolder, "bin", `ast-grep${exe}`)],
		["PATH", onPath("ast-grep")],
		["PATH (sg)", onPath("sg")],
		["project", join(process.cwd(), "node_modules", ".bin", `ast-grep${exe}`)],
		...["/opt/homebrew/bin", "/usr/local/bin"].flatMap((dir) => [["Homebrew", join(dir, "ast-grep")], ["Homebrew (sg)", join(dir, "sg")]]),
	].filter(([, path]) => path !== undefined);
}
function resolve() {
	for (const [, path] of candidates()) if (runnable(path) && (!basename(path).startsWith("sg") || isAstGrep(path))) return path;
	return undefined;
}
function required() {
	const found = resolve();
	if (found) return found;
	complain("ast-grep was not found (setgroups, which is also called sg, does not count).");
	complain(`  node ${join(skillDir, "scripts", "sg.mjs")} install     puts version ${pinned} into ${join(ownFolder, "bin")}`);
	complain(`  npm install -D @ast-grep/cli@${pinned}              into the project; numaru's code_search finds it there once the folder is trusted`);
	complain("Outside numaru and the project, and only when the user agrees: brew install ast-grep, cargo install ast-grep --locked,");
	complain("  pip install ast-grep-cli, scoop install main/ast-grep, npm install -g @ast-grep/cli.");
	throw new Exit(3);
}
function sg(binary, args, { capture = true, seconds = timeoutSeconds } = {}) {
	say(`run: ${[binary, ...args].map((part) => (/[\s$'"]/.test(part) ? JSON.stringify(part) : part)).join(" ")}`);
	const done = spawnSync(binary, args, { encoding: "utf8", timeout: seconds * 1000, killSignal: "SIGKILL", maxBuffer: 512 * 1024 * 1024, stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit" });
	if (done.error?.code === "ETIMEDOUT") throw new Exit(5, `ast-grep did not finish within ${seconds} s`);
	if (done.error) throw new Exit(4, `ast-grep could not start: ${done.error.message}`);
	return done;
}

/** The array of --json=compact; when it was cut off, the objects that are still whole. */
export function parseMatches(text) {
	if (!text.trim()) return [];
	try {
		const value = JSON.parse(text);
		return Array.isArray(value) ? value : [];
	} catch {
		return text.split("\n").map((line) => line.trim().replace(/,$/, "")).filter((line) => line.startsWith("{")).flatMap((line) => {
			try {
				const value = JSON.parse(line);
				return value && typeof value === "object" && !Array.isArray(value) ? [value] : [];
			} catch {
				return [];
			}
		});
	}
}
const fileCount = (matches) => new Set(matches.map((match) => match.file)).size;
function show(matches, replacements = false) {
	if (matches.length === 0) return console.log("(no matches)");
	const byFile = Map.groupBy(matches, (match) => match.file ?? "?");
	for (const file of [...byFile.keys()].sort()) {
		const items = byFile.get(file);
		console.log(`${file} (${items.length} ${items.length === 1 ? "match" : "matches"})`);
		for (const match of items) {
			const start = match.range?.start ?? {};
			const at = (value) => (Number.isInteger(value) ? value + 1 : "?");
			console.log(`  ${file}:${at(start.line)}:${at(start.column)}  ${(match.text ?? "").split("\n")[0]}`);
			if (replacements && "replacement" in match) console.log(`    -> ${(match.replacement ?? "").split("\n")[0]}`);
		}
	}
}
function checked(done) {
	if (done.status !== 0 && done.status !== 1) {
		process.stderr.write(done.stderr ?? "");
		throw new Exit(4, `ast-grep ended with ${done.status ?? done.signal}`);
	}
	return done;
}
function refuse(lists, force) {
	const lines = lists.flatMap(([label, found]) => (found.length ? [`${label}:`, ...found.map((item) => `  - ${item}`)] : []));
	if (lines.length === 0) return;
	complain("this does not look like an ast-grep pattern:");
	for (const line of lines) complain(line);
	if (force) return say("--force: running it anyway");
	complain("(--force runs it anyway)");
	throw new Exit(2);
}

function search(o) {
	const lang = language(o.lang);
	refuse([["pattern", problems(o.positional[0], lang)]], o.force);
	const args = ["run", "-p", o.positional[0], "--json=compact", ...(lang ? ["--lang", lang] : []), ...(o.context ? ["-C", o.context] : []), ...o.globs.flatMap((glob) => ["--globs", glob]), ...(o.positional.slice(1).length ? o.positional.slice(1) : ["."])];
	const matches = parseMatches(checked(sg(required(), args)).stdout);
	if (o.jsonOut) console.log(JSON.stringify(matches, null, 2));
	else {
		show(matches);
		if (matches.length) console.log(`${matches.length} ${matches.length === 1 ? "match" : "matches"} in ${fileCount(matches)} file(s)`);
	}
	if (matches.length === 0) say("no matches. If there should be some, check --lang and the shape of the pattern (node sg.mjs validate, --debug-query).");
	return 0;
}

function replace(o) {
	const [pattern, rewrite, ...paths] = o.positional;
	const lang = language(o.lang);
	refuse([["pattern", problems(pattern, lang)], ["rewrite", problems(rewrite, lang)]], o.force);
	const common = [...(lang ? ["--lang", lang] : []), ...o.globs.flatMap((glob) => ["--globs", glob]), ...(paths.length ? paths : ["."])];
	const binary = required();
	// ast-grep ignores --update-all next to --json, so the preview and the writing are two separate runs.
	const matches = parseMatches(checked(sg(binary, ["run", "-p", pattern, "-r", rewrite, "--json=compact", ...common])).stdout);
	if (matches.length === 0) {
		console.log("no matches; nothing to rewrite.");
		return 0;
	}
	const scope = `${matches.length} match(es) in ${fileCount(matches)} file(s)`;
	if (!o.apply) {
		console.log(`DRY-RUN: would rewrite ${scope}:`);
		show(matches, true);
		console.log("\nNothing was written. Run it again with --apply to change the files.");
		return 0;
	}
	checked(sg(binary, ["run", "-p", pattern, "-r", rewrite, "--update-all", ...common]));
	console.log(`APPLIED: rewrote ${scope}.`);
	return 0;
}

function pass(command, extra) {
	const done = sg(required(), [command, ...extra], { capture: false });
	return done.status ?? 4;
}
const scan = (o) =>
	pass("scan", [...(o.config ? ["-c", o.config] : []), ...(o.rule ? ["-r", o.rule] : []), ...(o.inlineRules ? ["--inline-rules", o.inlineRules] : []), ...(o.reportStyle ? ["--report-style", o.reportStyle] : []), ...(o.format ? ["--format", format(o.format)] : []), ...(o.apply ? ["-U"] : []), ...o.positional]);
function format(name) {
	if (!["github", "sarif"].includes(name)) throw new Exit(1, "--format takes github or sarif");
	return name;
}
const test = (o) => pass("test", [...(o.config ? ["-c", o.config] : []), ...(o.testDir ? ["-t", o.testDir] : []), ...(o.apply ? ["-U"] : [])]);
function scaffold(o) {
	const [what, name] = o.positional;
	if (!["project", "rule", "test", "util"].includes(what)) throw new Exit(1, "new takes project, rule, test or util");
	return pass("new", [what, ...(name ? [name] : []), ...(o.lang ? ["--lang", o.lang] : []), ...(o.yes ? ["--yes"] : [])]);
}

function validate(o) {
	const found = problems(o.positional[0], language(o.lang));
	for (const item of found) console.log(`hint: ${item}`);
	if (found.length) return 2;
	console.log("the pattern looks like code ast-grep can parse.");
	return 0;
}

function langs() {
	console.log(`ast-grep parses ${Object.keys(languages).length} languages:`);
	for (const [name, endings] of Object.entries(languages)) console.log(`  ${name.padEnd(12)} ${endings}`);
	console.log("\nShort names for --lang:");
	for (const [short, name] of Object.entries(shortNames).sort()) console.log(`  ${short.padEnd(8)} -> ${name}`);
	return 0;
}

function doctor() {
	console.log(`sg.mjs ${helperVersion} (pins ast-grep ${pinned})`);
	console.log(`node:     ${process.version}`);
	console.log(`platform: ${process.platform} ${process.arch}`);
	console.log(`skill:    ${skillDir}`);
	console.log(`own copy: ${join(ownFolder, "bin")}`);
	const found = resolve();
	if (!found) {
		console.log("ast-grep: NOT FOUND (node sg.mjs install)");
		return 1;
	}
	console.log(`ast-grep: ${found}`);
	const done = sg(found, ["--version"], { seconds: 5 });
	if (done.status !== 0) {
		console.log(`  --version ended with ${done.status}: ${(done.stderr ?? "").trim()}`);
		return 1;
	}
	console.log(`  version: ${done.stdout.trim()}`);
	if (!onPath("ast-grep") && !existsSync(join(process.cwd(), "node_modules", ".bin", `ast-grep${exe}`)))
		console.log("  numaru's code_search and code_rewrite look only on PATH and in the project; they will not see this copy.");
	return 0;
}

const npmPlatform = { "darwin-arm64": "darwin-arm64", "darwin-x64": "darwin-x64", "linux-arm64": "linux-arm64-gnu", "linux-x64": "linux-x64-gnu", "win32-arm64": "win32-arm64-msvc", "win32-ia32": "win32-ia32-msvc", "win32-x64": "win32-x64-msvc" };
const releaseTriple = { "darwin-arm64": "aarch64-apple-darwin", "darwin-x64": "x86_64-apple-darwin", "linux-arm64": "aarch64-unknown-linux-gnu", "linux-x64": "x86_64-unknown-linux-gnu", "win32-arm64": "aarch64-pc-windows-msvc", "win32-x64": "x86_64-pc-windows-msvc" };
const platformKey = `${process.platform}-${process.arch}`;
function place(file) {
	const target = join(ownFolder, "bin", `ast-grep${exe}`);
	mkdirSync(dirname(target), { recursive: true });
	const temporary = `${target}.${process.pid}.tmp`;
	copyFileSync(file, temporary);
	chmodSync(temporary, 0o755);
	renameSync(temporary, target);
	if (!isAstGrep(target)) {
		rmSync(target, { force: true });
		throw new Error("the installed file does not answer as ast-grep");
	}
	return target;
}
function byNpm(version) {
	const npm = onPath("npm") ?? (windows ? onPath("npm.cmd") : undefined);
	if (!npm) throw new Error("npm is not on PATH");
	const store = join(ownFolder, "npm");
	say(`npm install --prefix ${store} @ast-grep/cli@${version}`);
	const done = spawnSync(npm, ["install", "--prefix", store, "--no-audit", "--no-fund", "--ignore-scripts", "--no-save", `@ast-grep/cli@${version}`], { stdio: ["ignore", "ignore", "inherit"], shell: windows });
	if (done.status !== 0) throw new Error("npm could not install @ast-grep/cli");
	const name = npmPlatform[platformKey];
	const file = name && join(store, "node_modules", "@ast-grep", `cli-${name}`, `ast-grep${exe}`);
	if (!file || !existsSync(file)) throw new Error(`npm brought no ast-grep program for ${platformKey}`);
	return place(file);
}
export function unzipOne(archive, wanted) {
	let end = archive.length - 22;
	while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end--;
	if (end < 0) throw new Error("not a zip archive");
	const entries = new Map();
	let at = archive.readUInt32LE(end + 16);
	for (let index = 0; index < archive.readUInt16LE(end + 10); index++) {
		if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error("broken zip directory");
		const nameLength = archive.readUInt16LE(at + 28);
		const name = archive.toString("utf8", at + 46, at + 46 + nameLength).split("/").at(-1);
		entries.set(name, { method: archive.readUInt16LE(at + 10), size: archive.readUInt32LE(at + 20), local: archive.readUInt32LE(at + 42) });
		at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
	}
	// Since 0.45 the sg in the archive only starts the ast-grep beside it, so the order of wanted names matters.
	const entry = wanted.map((name) => entries.get(name)).find(Boolean);
	if (!entry) throw new Error(`none of ${wanted.join(", ")} is in the archive`);
	const start = entry.local + 30 + archive.readUInt16LE(entry.local + 26) + archive.readUInt16LE(entry.local + 28);
	const data = archive.subarray(start, start + entry.size);
	if (entry.method === 0) return data;
	if (entry.method === 8) return inflateRawSync(data);
	throw new Error(`zip method ${entry.method} is not supported`);
}
async function byRelease(version) {
	const triple = releaseTriple[platformKey];
	if (!triple) throw new Error(`ast-grep publishes no archive for ${platformKey}`);
	const url = `${releases}/${version}/app-${triple}.zip`;
	say(`download ${url}`);
	const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	const program = unzipOne(Buffer.from(await response.arrayBuffer()), [`ast-grep${exe}`, `sg${exe}`]);
	const scratch = mkdtempSync(join(tmpdir(), "numaru-ast-grep-"));
	try {
		writeFileSync(join(scratch, "ast-grep"), program);
		return place(join(scratch, "ast-grep"));
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
function intoProject(version) {
	const npm = onPath("npm") ?? (windows ? onPath("npm.cmd") : undefined);
	if (!npm) throw new Error("npm is not on PATH");
	const done = spawnSync(npm, ["install", "-D", `@ast-grep/cli@${version}`], { stdio: "inherit", shell: windows });
	if (done.status !== 0) throw new Error("npm install -D failed");
	return join(process.cwd(), "node_modules", ".bin", `ast-grep${exe}`);
}
async function install(o) {
	const version = o.version ?? pinned;
	if (!o.method) {
		const found = resolve();
		if (found) {
			console.log(`ast-grep is already there: ${found}`);
			return 0;
		}
	}
	const methods = { npm: byNpm, github: byRelease, project: intoProject };
	if (o.method && !(o.method in methods)) throw new Exit(1, "--method takes npm, github or project");
	const order = o.method ? [o.method] : o.fallback ? ["npm", "github"] : ["npm"];
	for (const method of order) {
		try {
			const path = await methods[method](version);
			console.log(`installed ast-grep ${version} by ${method}: ${path}`);
			if (method !== "project") console.log(`For direct use and for code_search put ${dirname(path)} on PATH before numaru starts; sg.mjs finds it anyway.`);
			return 0;
		} catch (error) {
			say(`${method}: ${error.message}`);
		}
	}
	complain("no method worked. Ask the user for one of: brew install ast-grep, cargo install ast-grep --locked, pip install ast-grep-cli,");
	complain("scoop install main/ast-grep, or an archive from https://github.com/ast-grep/ast-grep/releases.");
	return 2;
}

const usage = `usage: node sg.mjs [-q] [--timeout <seconds>] <command> ...
  search <pattern> [path...] [--lang L] [--globs G]... [-C N] [--json-out] [--force]
  replace <pattern> <rewrite> [path...] [--lang L] [--globs G]... [--apply] [--force]
  scan [path...] [-c sgconfig.yml] [-r rule.yml] [--inline-rules YAML] [--report-style rich|medium|short] [--format github|sarif] [-U]
  test [-c sgconfig.yml] [-t dir] [-U]
  new project|rule|test|util [name] [--lang L] [-y]
  validate <pattern> [--lang L]          offline, never calls ast-grep
  langs | doctor | install [--method=npm|github|project] [--version=X] [--no-fallback]
exit: 0 done, 1 wrong call, 2 pattern refused or install failed, 3 no ast-grep, 4 ast-grep failed, 5 timeout`;
const valued = { "--lang": "lang", "-l": "lang", "--globs": "globs", "-C": "context", "--context": "context", "-c": "config", "--config": "config", "-r": "rule", "--rule": "rule", "--inline-rules": "inlineRules", "--report-style": "reportStyle", "--format": "format", "-t": "testDir", "--test-dir": "testDir", "--timeout": "timeout" };
const flags = { "--json-out": "jsonOut", "--force": "force", "--apply": "apply", "-U": "apply", "--update": "apply", "-y": "yes", "--yes": "yes", "-q": "quiet", "--quiet": "quiet", "--no-fallback": "noFallback" };
export function parse(argv) {
	const o = { positional: [], globs: [], fallback: true };
	for (let index = 0; index < argv.length; index++) {
		const word = argv[index];
		const [flag, inline] = word.startsWith("--") && word.includes("=") ? [word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1)] : [word, undefined];
		if (flag === "--version" && o.command === undefined) o.helperVersion = true;
		else if (flag === "--method" || flag === "--version") o[flag.slice(2)] = inline ?? argv[++index];
		else if (flag in valued) {
			const value = inline ?? argv[++index];
			if (value === undefined) throw new Exit(1, `${flag} needs a value`);
			if (valued[flag] === "globs") o.globs.push(value);
			else o[valued[flag]] = value;
		} else if (flag in flags) o[flags[flag]] = true;
		else if (flag === "-h" || flag === "--help") o.help = true;
		else if (word.startsWith("-") && word.length > 1 && o.command !== undefined && !/^-\d/.test(word)) throw new Exit(1, `unknown option ${word}`);
		else if (o.command === undefined) o.command = word;
		else o.positional.push(word);
	}
	if (o.noFallback) o.fallback = false;
	return o;
}

const commands = { search: [1, search], replace: [2, replace], scan: [0, scan], test: [0, test], new: [1, scaffold], validate: [1, validate], langs: [0, langs], doctor: [0, doctor], install: [0, install] };
async function main(argv) {
	const o = parse(argv);
	if (o.helperVersion) return console.log(`sg.mjs ${helperVersion}`), 0;
	if (o.help || o.command === undefined) return console.log(usage), o.help ? 0 : 1;
	quiet = Boolean(o.quiet);
	if (o.timeout !== undefined) {
		timeoutSeconds = Number(o.timeout);
		if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw new Exit(1, "--timeout takes seconds above 0");
	}
	const entry = commands[o.command];
	if (!entry) throw new Exit(1, `unknown command ${o.command}\n${usage}`);
	if (o.positional.length < entry[0]) throw new Exit(1, `${o.command} needs ${entry[0]} argument(s)\n${usage}`);
	return entry[1](o);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (error) {
		if (!(error instanceof Exit)) throw error;
		if (error.message) complain(error.message);
		process.exitCode = error.code;
	}
}
