#!/usr/bin/env node
// Finds the junk tests a text search can see, part of the `programming` skill.
//   node check-test-junk.mjs [--json] <file-or-dir>...
//
// Rule id       Reported when
// prose-pin     the wording of a file read from .md .mdc .txt .prompt is asserted
// source-grep   text is looked up in a source file that was read as text
// fixed-sleep   a test waits for a time instead of an event (a delay of literal 0 is a tick and passes)
// focused       .only: the rest of the suite is silently left out
// skipped       .skip, xit, @pytest.mark.skip, #[ignore], t.Skip
// self-compare  a value is compared with itself
// lower-bound   a length is only asserted to be more than 1 or more, or at least 2 or more
//
// Files: *.test.* and *.spec.* of JavaScript and TypeScript, *_test.go, test_*.py, *_test.py, and .rs files that hold
// tests (there from the first #[cfg(test)] on). prose-pin and source-grep know JavaScript, TypeScript and Python;
// lower-bound knows these three as well. Folders are walked without .git .venv __pycache__ build dist node_modules
// target vendor.
//
// A line is waived with a comment that names the rule and says why:  // test-junk-ok: fixed-sleep the debounce is tested
// A finding is a candidate, not a verdict: references/junk-tests.md says how each kind is proven.
// Exit status: 0 nothing found, 1 findings, 2 for a wrong call (no argument, a missing path, no test file).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";

const RULES = ["prose-pin", "source-grep", "fixed-sleep", "focused", "skipped", "self-compare", "lower-bound"];
const MESSAGES = {
	"prose-pin": "the wording of a text is pinned; assert a value a program reads out of it, or write no test",
	"source-grep": "a source file is searched as text; run the code and assert what it does",
	"fixed-sleep": "waits for the clock; wait for the event or the change of state",
	focused: "only this test runs, the others are left out without a word",
	skipped: "a parked test; repair it, or delete it with its proof",
	"self-compare": "both sides are the same value; take the expected one from the input of the test",
	"lower-bound": "still passes when an item is lost; assert the exact set",
};
const SKIPPED_FOLDERS = new Set([".git", ".venv", "__pycache__", "build", "dist", "node_modules", "target", "vendor"]);
const LANGUAGES = { ".py": "python", ".rs": "rust", ".go": "go" };
for (const extension of [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]) LANGUAGES[extension] = "script";

const TEST_NAME = { script: /\.(?:test|spec)\.\w+$/, go: /_test\.go$/, python: /^test_.*\.py$|_test\.py$/, rust: /\.rs$/ };
const RUST_TEST = /#\[cfg\(test\)\]|#\[(?:\w+::)*test\b/;

const LINE_RULES = {
	script: {
		focused: /\b(?:test|it|describe)(?:\.\w+)*\.only\b/,
		skipped: /\b(?:test|it|describe)(?:\.\w+)*\.skip\b|\bx(?:it|test|describe)\s*\(/,
		"self-compare": /\bexpect\(\s*(.{1,200}?)\s*\)\.to(?:Be|Equal|StrictEqual)\(\s*\1\s*\)|\bassert\.(?:e|deepE|strictE|deepStrictE)qual\(\s*(.{1,200}?)\s*,\s*\2\s*[,)]/,
		"lower-bound": /\.(?:length|size|count)\s*\)\s*\.toBeGreaterThan(?:\(\s*[1-9]|OrEqual\(\s*(?:[2-9]|\d\d))|\bassert(?:\.ok)?\([^()]*\.(?:length|size)\s*(?:>\s*[1-9]|>=\s*(?:[2-9]|\d\d))/,
	},
	python: {
		"fixed-sleep": /\btime\.sleep\(|\bawait\s+(?:asyncio|anyio|trio)\.sleep\(\s*(?!0\s*\))/,
		skipped: /@pytest\.mark\.skip\b|\bpytest\.skip\(|\bunittest\.skip\b/,
		"self-compare": /\bassert\s+(.{1,200}?)\s*==\s*\1\s*(?:[,#]|$)|\.assertEqual\(\s*(.{1,200}?)\s*,\s*\2\s*[,)]/,
		"lower-bound": /\bassert\s+len\(.+\)\s*(?:>\s*[1-9]|>=\s*(?:[2-9]|\d\d))/,
	},
	rust: {
		"fixed-sleep": /\bthread::sleep\(|\btokio::time::sleep\(/,
		skipped: /#\[ignore\b/,
		"self-compare": /\bassert_eq!\(\s*(.{1,200}?)\s*,\s*\1\s*[,)]/,
	},
	go: {
		"fixed-sleep": /\btime\.Sleep\(/,
		skipped: /\bt\.Skip(?:f|Now)?\(/,
		"self-compare": /\b(?:Equal|Exactly)\(\s*t\s*,\s*(.{1,200}?)\s*,\s*\1\s*[,)]/,
	},
};

/** A wait up to the point where its delay begins; what follows decides whether it is only a tick. */
const SCRIPT_WAITS = /\bawait\s+(?:Bun\.)?sleep\(|\bsetTimeout\(\s*(?:resolve|res|r|done|cb)\s*,|\bnew Promise\(\s*\(?\s*(\w+)[^)=]*\)?\s*=>\s*\{?\s*setTimeout\(\s*\1\s*,/g;

/** Offset of the first character at or after `at` that is neither blank nor in a comment. */
function pastComments(text, at) {
	for (let index = at; index < text.length; ) {
		if (/\s/.test(text[index])) index++;
		else if (text.startsWith("//", index)) index = endOf(text, "\n", index);
		else if (text.startsWith("/*", index)) index = endOf(text, "*/", index + 2);
		else return index;
	}
	return text.length;
}
function endOf(text, mark, from) {
	const found = text.indexOf(mark, from);
	return found === -1 ? text.length : found + mark.length;
}
function isTick(text, at) {
	const start = pastComments(text, at);
	return text[start] === "0" && /[,)]/.test(text[pastComments(text, start + 1)] ?? ")");
}

// ---------------------------------------------------------------- what was read from a file

const PROSE = /\.(?:md|mdc|txt|prompt)$/;
const SOURCE = /\.(?:[cm]?[jt]sx?|py|rs|go)$/;
const READ_CALL = /\b(?:readFileSync|readFile|readTextSync|Bun\.file)\(|\b(?:open|Path)\(/;

/** "prose-pin", "source-grep" or undefined, by the first file name in the arguments of a read. */
function kindOfRead(text) {
	const call = READ_CALL.exec(text);
	if (call === null) return undefined;
	for (const [, name] of text.slice(call.index).matchAll(/["'`]([^"'`]+)["'`]/g)) {
		if (PROSE.test(name)) return "prose-pin";
		if (SOURCE.test(name)) return "source-grep";
	}
	return undefined;
}

const ASSIGNED = { script: /\b(?:const|let|var)\s+(\w+)\s*=\s*(.*)$/, python: /^\s*(\w+)\s*(?::[^=]+)?=\s*(.*)$/ };
const LOOKUPS = {
	script: [
		/\bexpect\(\s*(.+?)\s*\)(?:\.not)?\.to(?:Contain|Match|Include|StartWith|EndWith)\w*\(/,
		/\bexpect\(\s*(.+?)\.(?:includes|match|indexOf|search|startsWith|endsWith)\(/,
		/\bassert\.(?:match|doesNotMatch)\(\s*(.+?)\s*,/,
		/\bassert(?:\.ok)?\(\s*!?\s*(.+?)\.(?:includes|match|startsWith|endsWith)\(/,
	],
	python: [/\bassert\s+["'].*["']\s+(?:not\s+)?in\s+(.+)$/],
};

function lookedUp(line, language, read) {
	for (const pattern of LOOKUPS[language] ?? []) {
		const subject = pattern.exec(line)?.[1];
		if (subject === undefined) continue;
		const kind = read.get(/^\w+/.exec(subject)?.[0]) ?? kindOfRead(subject);
		if (kind !== undefined) return kind;
	}
	return undefined;
}

// ---------------------------------------------------------------- files

function* filesOf(path) {
	if (statSync(path).isFile()) yield path;
	else
		for (const entry of readdirSync(path, { withFileTypes: true })) {
			if (entry.isFile()) yield join(path, entry.name);
			else if (entry.isDirectory() && !SKIPPED_FOLDERS.has(entry.name)) yield* filesOf(join(path, entry.name));
		}
}

function scan(file, language, text) {
	const lines = text.split("\n");
	const comment = language === "python" ? "#" : "//";
	const first = language === "rust" ? Math.max(0, lines.findIndex((line) => line.includes("#[cfg(test)]"))) : 0;
	const read = new Map();
	const found = [];
	const report = (index, rule) => {
		if (!new RegExp(`test-junk-ok:\\s*${rule}\\b`).test(lines[index])) found.push({ file, line: index + 1, rule, message: MESSAGES[rule] });
	};
	lines.forEach((line, index) => {
		if (index < first || line.trimStart().startsWith(comment)) return;
		const [, name, value] = ASSIGNED[language]?.exec(line) ?? [];
		if (name !== undefined) {
			const kind = kindOfRead(value);
			if (kind === undefined) read.delete(name);
			else read.set(name, kind);
		}
		for (const [rule, pattern] of Object.entries(LINE_RULES[language])) if (pattern.test(line)) report(index, rule);
		const kind = lookedUp(line, language, read);
		if (kind !== undefined) report(index, kind);
	});
	if (language === "script") {
		const waits = new Set();
		for (const wait of text.matchAll(SCRIPT_WAITS)) if (!isTick(text, wait.index + wait[0].length)) waits.add(text.slice(0, wait.index + wait[0].length).split("\n").length - 1);
		for (const index of waits) if (!lines[index].trimStart().startsWith(comment)) report(index, "fixed-sleep");
	}
	return found.sort((a, b) => a.line - b.line);
}

const args = process.argv.slice(2);
const paths = args.filter((arg) => arg !== "--json");
const wrong = (message) => {
	console.error(message);
	process.exit(2);
};
if (paths.length === 0 || paths.some((path) => path.startsWith("-"))) wrong("usage: check-test-junk.mjs [--json] <file-or-dir>...");
for (const path of paths) if (!existsSync(path)) wrong(`error: ${path} does not exist`);

const findings = [];
let scanned = 0;
for (const file of new Set(paths.flatMap((path) => [...filesOf(path)]))) {
	const language = LANGUAGES[extname(file)];
	if (language === undefined || !TEST_NAME[language].test(basename(file))) continue;
	const text = readFileSync(file, "utf8");
	if (language === "rust" && !RUST_TEST.test(text)) continue;
	scanned++;
	findings.push(...scan(file, language, text));
}
if (scanned === 0) wrong("no test file among these paths (*.test.*, *.spec.*, *_test.go, test_*.py, *_test.py, .rs with tests)");
if (args.includes("--json")) console.log(JSON.stringify({ files: scanned, findings, rules: RULES }, null, 2));
else {
	for (const { file, line, rule, message } of findings) console.log(`${file}:${line}: [${rule}] ${message}`);
	console.log(`${findings.length} finding(s) in ${scanned} test file(s).`);
}
process.exit(findings.length === 0 ? 0 : 1);
