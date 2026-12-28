#!/usr/bin/env node
// Reads a binary as bytes, so that nothing is lost the way `strings -n N` loses short runs.
//   node bytes.mjs identify <file>
//   node bytes.mjs find <file> <needle> [--hex] [--limit N] [--context N]
//   node bytes.mjs carve <file> --out <file> [--from N] [--until N]
//   node bytes.mjs asar <file> --out <file>
//   node bytes.mjs template <file> --at N
//   node bytes.mjs body <file> --at N
// Every command prints one JSON object on stdout. A failure prints {"error": …} and exits with 1.
import { readFileSync, writeFileSync } from "node:fs";

export const BUNDLERS = {
	bun: ["// @bun", "@oven/bun-", "bun-lockfile-format-v", "#!/usr/bin/env bun"],
	"node-sea": ["NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1"],
	pkg: ["pkg/prelude", "pkg/lib/bootstrap.js", "PAYLOAD_POSITION"],
	deno: ["ESZIP_V2", "denort", "deno_runtime"],
	electron: ["app.asar", "Squirrel.Mac", "ELECTRON_RUN_AS_NODE"],
	pyinstaller: ["_MEIPASS", "PyInstaller", "MEI\x0c\x0b\x0a\x0b\x0e", "pyi-runtime-tmpdir"],
	nexe: ["<nexe~~sentinel>", "nexe_compile"],
	tauri: ["tauri::", "__TAURI_", "wry::"],
};
const HINTS = ["node_modules", "webpack", "esbuild", "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0"];
const STARTS = ["// @bun", '"use strict"', "'use strict'", "#!/usr/bin/env"];
const ZERO_RUN = 1024;
const BUN_TRAILER = Buffer.from("\n---- Bun! ----\n", "latin1");

/** Offset of the trailer that `bun build --compile` writes after the program, or -1. The bun runtime carries the same text once as a constant, so only a second copy counts. */
export function bunTrailer(data) {
	const first = data.indexOf(BUN_TRAILER);
	const last = data.lastIndexOf(BUN_TRAILER);
	return first !== -1 && last !== first ? last : -1;
}

const fail = (message) => {
	process.stdout.write(`${JSON.stringify({ error: message })}\n`);
	process.exit(1);
};
const print = (value) => process.stdout.write(`${JSON.stringify(value, null, 1)}\n`);

function options(list) {
	const named = {};
	const plain = [];
	for (let index = 0; index < list.length; index++) {
		const item = list[index];
		if (item === "--") {
			plain.push(...list.slice(index + 1));
			break;
		}
		if (item === "--hex") named.hex = true;
		else if (item.startsWith("--")) named[item.slice(2)] = list[++index];
		else plain.push(item);
	}
	return { named, plain };
}
const number = (value, name) => {
	if (value === undefined) return undefined;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < 0) fail(`--${name} needs a whole number of bytes, not ${value}`);
	return parsed;
};

export function escape(bytes) {
	let text = "";
	for (const byte of bytes) {
		if (byte === 0x0a) text += "\\n";
		else if (byte === 0x09) text += "\\t";
		else if (byte === 0x0d) text += "\\r";
		else if (byte === 0x5c) text += "\\\\";
		else if (byte >= 0x20 && byte < 0x7f) text += String.fromCharCode(byte);
		else text += `\\x${byte.toString(16).padStart(2, "0")}`;
	}
	return text;
}

export function offsets(data, needle, limit = Infinity) {
	const found = [];
	let count = 0;
	for (let at = data.indexOf(needle); at !== -1; at = data.indexOf(needle, at + 1)) {
		if (found.length < limit) found.push(at);
		count++;
	}
	return { count, found };
}

function format(data) {
	const magic = data.subarray(0, 4).toString("hex");
	if (magic === "7f454c46") return "ELF";
	if (["feedface", "feedfacf", "cefaedfe", "cffaedfe"].includes(magic)) return "Mach-O";
	if (magic === "cafebabe") return "Mach-O universal (or Java class)";
	if (data.subarray(0, 2).toString("latin1") === "MZ") return "PE";
	return "unknown";
}

export function identify(data) {
	const bundlers = [];
	for (const [name, markers] of Object.entries(BUNDLERS)) {
		const hits = {};
		for (const marker of markers) {
			const at = data.indexOf(Buffer.from(marker, "latin1"));
			if (at !== -1) hits[escape(Buffer.from(marker, "latin1"))] = at;
		}
		if (Object.keys(hits).length > 0) bundlers.push({ name, markers: hits });
	}
	const hints = Object.fromEntries(HINTS.map((hint) => [hint, data.indexOf(Buffer.from(hint, "latin1"))]).filter(([, at]) => at !== -1));
	const megabytes = Math.round((data.length / 1_048_576) * 10) / 10;
	const verdict = bundlers.length > 0 ? "bundled" : "native";
	return {
		format: format(data),
		megabytes,
		large: megabytes >= 50,
		verdict,
		bunProgram: bunTrailer(data) !== -1,
		bundlers,
		hints,
		next: verdict === "bundled" ? "references/runtimes/bundled-js-binary.md" : "references/runtimes/native-binary.md",
	};
}

export function carve(data, from, until) {
	let start = from;
	let marker;
	const trailer = bunTrailer(data);
	if (start === undefined && until === undefined && trailer !== -1) {
		start = data.lastIndexOf(Buffer.from("// @bun", "latin1"), trailer);
		const end = data.indexOf(0, start);
		if (start !== -1 && end !== -1 && end < trailer) return { start, end, bytes: end - start, marker: "the last // @bun before the Bun trailer", endsAt: "a zero byte", tail: escape(data.subarray(Math.max(start, end - 200), end)) };
		start = undefined;
	}
	if (start === undefined) {
		for (const candidate of STARTS) {
			const at = data.indexOf(Buffer.from(candidate, "latin1"));
			if (at !== -1 && (start === undefined || at < start)) [start, marker] = [at, candidate];
		}
		if (start === undefined) return { error: `no bundle start found (${STARTS.join(", ")}); the file may not be a single-string bundle, or the markers were stripped. Try find with a text you know from the program.` };
	}
	let end = until ?? data.indexOf(Buffer.alloc(ZERO_RUN), start);
	if (end === -1 || end > data.length) end = data.length;
	if (end <= start) return { error: `the end ${end} is not after the start ${start}` };
	return { start, end, bytes: end - start, marker: marker ?? "--from", endsAt: until === undefined ? (end === data.length ? "end of file" : `${ZERO_RUN} zero bytes`) : "--until", tail: escape(data.subarray(Math.max(start, end - 200), end)) };
}

/** Archives in the asar format: an 8-byte Pickle with the header size, then a Pickle holding the JSON index, then the files. */
export function asar(data) {
	const candidates = [];
	const opening = Buffer.from('{"files":', "latin1");
	for (let at = data.indexOf(opening); at !== -1; at = data.indexOf(opening, at + 1)) {
		const head = at - 16;
		if (head < 0) continue;
		const [four, size, payload, length] = [0, 4, 8, 12].map((offset) => data.readUInt32LE(head + offset));
		if (four !== 4 || payload + 4 !== size || length + 4 > payload || payload - length - 4 > 3 || at + length > data.length) continue;
		let index;
		try {
			index = JSON.parse(data.subarray(at, at + length).toString("utf8"));
		} catch {
			continue;
		}
		if (typeof index?.files !== "object" || index.files === null) continue;
		let files = 0;
		let last = 0;
		const walk = (node) => {
			for (const entry of Object.values(node)) {
				if (entry.files !== undefined) walk(entry.files);
				else if (!entry.unpacked && entry.offset !== undefined) {
					files++;
					last = Math.max(last, Number(entry.offset) + Number(entry.size ?? 0));
				}
			}
		};
		walk(index.files);
		const end = head + 8 + size + last;
		if (end > data.length) continue;
		candidates.push({ offset: head, headerSize: size, files, end, bytes: end - head });
	}
	return candidates;
}

const BRACKETS = { "(": ")", "{": "}", "[": "]" };
const QUOTES = new Set(['"', "'"]);
function skipString(text, at) {
	const quote = text[at];
	let index = at + 1;
	while (index < text.length && text[index] !== quote) index += text[index] === "\\" ? 2 : 1;
	return index + 1;
}
function skipComment(text, at) {
	if (text[at] !== "/") return at;
	if (text[at + 1] === "/") {
		const end = text.indexOf("\n", at);
		return end === -1 ? text.length : end + 1;
	}
	if (text[at + 1] === "*") {
		const end = text.indexOf("*/", at + 2);
		return end === -1 ? text.length : end + 2;
	}
	return at;
}
/** Index of the closing backtick of the template literal whose opening backtick is at `at`, or -1. */
export function templateEnd(text, at) {
	let index = at + 1;
	while (index < text.length) {
		const char = text[index];
		if (char === "\\") index += 2;
		else if (char === "`") return index;
		else if (char === "$" && text[index + 1] === "{") {
			const close = balanced(text, index + 1);
			if (close === -1) return -1;
			index = close + 1;
		} else index++;
	}
	return -1;
}
/** Index of the bracket that closes the one at `at`, skipping strings, templates and comments; -1 when unbalanced. */
export function balanced(text, at) {
	const stack = [BRACKETS[text[at]]];
	let index = at + 1;
	while (index < text.length) {
		const char = text[index];
		const afterComment = skipComment(text, index);
		if (afterComment !== index) index = afterComment;
		else if (QUOTES.has(char)) index = skipString(text, index);
		else if (char === "`") {
			const end = templateEnd(text, index);
			if (end === -1) return -1;
			index = end + 1;
		} else {
			if (BRACKETS[char] !== undefined) stack.push(BRACKETS[char]);
			else if (char === stack.at(-1)) {
				stack.pop();
				if (stack.length === 0) return index;
			}
			index++;
		}
	}
	return -1;
}
/** The function that starts at `at` (its `function` keyword, its name or the `(` of an arrow): parameters first, then the body. */
export function functionEnd(text, at) {
	const open = text.indexOf("(", at);
	if (open === -1) return -1;
	const close = balanced(text, open);
	if (close === -1) return -1;
	let index = close + 1;
	while (/\s/.test(text[index] ?? "")) index++;
	if (text.startsWith("=>", index)) {
		index += 2;
		while (/\s/.test(text[index] ?? "")) index++;
		if (text[index] !== "{") {
			// an arrow with an expression body ends at the first , ; or closing bracket on its own level
			while (index < text.length) {
				const char = text[index];
				let next = index + 1;
				if (QUOTES.has(char)) next = skipString(text, index);
				else if (char === "`") next = templateEnd(text, index) + 1;
				else if (BRACKETS[char] !== undefined) next = balanced(text, index) + 1;
				else if (/[,;)\]}\n]/.test(char)) return index - 1;
				if (next === 0) return -1;
				index = next;
			}
			return text.length - 1;
		}
	}
	if (text[index] !== "{") return -1;
	return balanced(text, index);
}

function cut(file, at, finder, what) {
	const data = readFileSync(file);
	if (at === undefined) fail("--at <offset> is required");
	if (at >= data.length) fail(`--at ${at} is past the end of the file (${data.length} bytes)`);
	const text = data.toString("latin1");
	if (what === "template" && text[at] !== "`") fail(`there is no backtick at ${at} but ${JSON.stringify(text[at])}`);
	const end = finder(text, at);
	if (end === -1) fail(`no end found for the ${what} at ${at}; it may contain a regular expression literal with a quote or backtick`);
	return { start: at, end: end + 1, bytes: end + 1 - at, text: data.subarray(at, end + 1).toString("utf8") };
}

function main() {
	const [command, ...rest] = process.argv.slice(2);
	const { named, plain } = options(rest);
	const file = plain[0];
	if (command === undefined || file === undefined) fail("usage: bytes.mjs identify|find|carve|asar|template|body <file> [options]");
	let data;
	const load = () => {
		try {
			data ??= readFileSync(file);
		} catch (error) {
			fail(`cannot read ${file}: ${error.message}`);
		}
		return data;
	};
	switch (command) {
		case "identify":
			return print({ file, ...identify(load()) });
		case "find": {
			const raw = plain[1];
			if (raw === undefined || raw === "") fail("find needs a needle");
			const needle = named.hex ? Buffer.from(raw.replace(/\s+/g, ""), "hex") : Buffer.from(raw, "utf8");
			const limit = number(named.limit, "limit") ?? 20;
			const around = number(named.context, "context");
			const { count, found } = offsets(load(), needle, limit);
			const result = { file, needle: escape(needle), count, offsets: found };
			if (around !== undefined) result.contexts = found.map((at) => ({ at, text: escape(data.subarray(Math.max(0, at - around), at + needle.length + around)) }));
			return print(result);
		}
		case "carve": {
			if (named.out === undefined) fail("carve needs --out <file>");
			const result = carve(load(), number(named.from, "from"), number(named.until, "until"));
			if (result.error !== undefined) fail(result.error);
			writeFileSync(named.out, data.subarray(result.start, result.end));
			return print({ file, out: named.out, ...result });
		}
		case "asar": {
			if (named.out === undefined) fail("asar needs --out <file>");
			const found = asar(load());
			if (found.length === 0) fail("no valid asar header found (a 16-byte Pickle header followed by a JSON index with files)");
			const [first] = found;
			writeFileSync(named.out, data.subarray(first.offset, first.end));
			return print({ file, out: named.out, ...first, others: found.slice(1).map((item) => item.offset) });
		}
		case "template":
			return print({ file, ...cut(file, number(named.at, "at"), templateEnd, "template") });
		case "body":
			return print({ file, ...cut(file, number(named.at, "at"), functionEnd, "function") });
		default:
			fail(`unknown command ${command}`);
	}
}

if (import.meta.url === `file://${process.argv[1]}`) main();
