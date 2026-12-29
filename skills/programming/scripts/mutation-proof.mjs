#!/usr/bin/env node
// Shows whether a test can fail: breaks one place of a source file, runs the tests, puts the file back.
//   node mutation-proof.mjs --file <source> --find <text> --replace <text> --test '<label>=<command>' [--test ...]
//                           [--cwd <folder>] [--timeout <seconds>] [--json]
//   node mutation-proof.mjs --file <source> --restore      after a run that was killed hard
//
// --find must occur exactly once. A command is split at spaces, '...' and "..." keep words together, no shell is used.
// Every command runs twice: on the untouched file, where it must pass, and on the broken one.
//   red    it failed on the broken file: the test noticed
//   green  it passed on the broken file: the test cannot see this mistake
// A command that is still running after --timeout (120 s) is ended and counts as red, with a note.
//
// The file is put back byte for byte after the run, after an error and after SIGINT, SIGTERM or SIGHUP. Until then a
// copy lies in the temp folder; if even that chance was lost (SIGKILL), the next call for the same file puts it back.
// Exit status: 0 ran and put back, 1 no proof (text not found once, a test that was red before, a command that does not
// start, a file that changed meanwhile), 2 wrong call, 129/130/143 stopped by a signal and put back.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const usage = "usage: mutation-proof.mjs --file <source> --find <text> --replace <text> --test '<label>=<command>' [--test ...] [--cwd <folder>] [--timeout <seconds>] [--json]\n       mutation-proof.mjs --file <source> --restore";
const TAIL_LINES = 30;
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

class NoProof extends Error {}
const quit = (message) => {
	console.error(`${message}\n${usage}`);
	process.exit(2);
};
const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

function options() {
	try {
		return parseArgs({
			options: {
				file: { type: "string" },
				find: { type: "string" },
				replace: { type: "string" },
				test: { type: "string", multiple: true, default: [] },
				cwd: { type: "string", default: "." },
				timeout: { type: "string", default: "120" },
				json: { type: "boolean", default: false },
				restore: { type: "boolean", default: false },
			},
		}).values;
	} catch (error) {
		return quit(error.message);
	}
}

/** `label=node --test "a file.js"` as a label and its words. */
function testOf(spec) {
	const cut = spec.indexOf("=");
	const words = [...spec.slice(cut + 1).matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(([word]) => word.replace(/"([^"]*)"|'([^']*)'/g, (_, double, single) => double ?? single));
	if (cut < 1 || words.length === 0) quit(`--test needs '<label>=<command>', not ${JSON.stringify(spec)}`);
	return { label: spec.slice(0, cut), words };
}

/** Places of `part` in `bytes`, overlapping ones too. */
function placesOf(bytes, part) {
	const places = [];
	for (let at = bytes.indexOf(part); at !== -1; at = bytes.indexOf(part, at + 1)) places.push(at);
	return places;
}

// ---------------------------------------------------------------- the copy in the temp folder

const copyOf = (file) => join(tmpdir(), `numaru-mutation-${hashOf(file).slice(0, 24)}.json`);

function isRunning(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

/** Puts back what a killed run left broken. True when there was something to put back. */
function recover(file) {
	const copy = copyOf(file);
	if (!existsSync(copy)) return false;
	const entry = lstatSync(copy);
	if (!entry.isFile() || (process.getuid !== undefined && entry.uid !== process.getuid())) throw new NoProof(`${copy} is not a file of yours; look at it and remove it`);
	const left = JSON.parse(readFileSync(copy, "utf8"));
	if (isRunning(left.pid)) throw new NoProof(`another proof is at work on ${file} (process ${left.pid})`);
	const now = hashOf(readFileSync(file));
	if (now === left.broken) writeFileSync(file, Buffer.from(left.original, "base64"));
	else if (now !== left.sha256) throw new NoProof(`${file} was changed after a run that was killed; its former content is in ${copy} (base64, field "original"). Compare, then remove that file`);
	rmSync(copy);
	rmSync(join(tmpdir(), basename(left.scratch)), { recursive: true, force: true });
	return now === left.broken;
}

// ---------------------------------------------------------------- running a command

const running = new Set();

/** The process and everything it started; they share the group of this program, so a group signal would hit it too. */
function endTree(pid) {
	if (process.platform === "win32") {
		spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"]);
		return;
	}
	const table = (spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout ?? "").split("\n").map((line) => line.trim().split(/\s+/).map(Number));
	const tree = [pid];
	for (const parent of tree) for (const [child, owner] of table) if (owner === parent) tree.push(child);
	for (const one of tree) {
		try {
			process.kill(one, "SIGKILL");
		} catch (error) {
			if (error.code !== "ESRCH") throw error;
		}
	}
}

/** Output goes to a file: a pipe stays open as long as any grandchild lives, and the wait with it. */
async function runOnce({ words }, { cwd, seconds, scratch }) {
	const log = join(scratch, "output");
	const out = openSync(log, "w");
	// Python finds a compiled file by date (whole seconds) and size: without these two it could run the old code on the
	// broken file, or the broken code after the file was put back.
	const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONPYCACHEPREFIX: join(scratch, "pycache") };
	const child = spawn(words[0], words.slice(1), { cwd, env, stdio: ["ignore", out, out] });
	running.add(child);
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		endTree(child.pid);
	}, seconds * 1000);
	try {
		const code = await new Promise((done, failed) => {
			child.once("error", failed);
			child.once("exit", (status, signal) => done(status ?? signal));
		});
		return { code, timedOut, tail: readFileSync(log, "utf8").trimEnd().split("\n").slice(-TAIL_LINES).join("\n") };
	} catch (error) {
		throw new NoProof(`${words[0]} does not start: ${error.message}`);
	} finally {
		clearTimeout(timer);
		running.delete(child);
		closeSync(out);
	}
}

// ---------------------------------------------------------------- the proof

async function prove({ file, find, replace, tests, cwd, seconds }) {
	const original = readFileSync(file);
	const part = Buffer.from(find);
	const places = placesOf(original, part);
	if (places.length !== 1) throw new NoProof(`--find occurs ${places.length} times in ${file}; it must occur exactly once`);
	const broken = Buffer.concat([original.subarray(0, places[0]), Buffer.from(replace), original.subarray(places[0] + part.length)]);
	const scratch = mkdtempSync(join(tmpdir(), "numaru-mutation-run-"));
	const copy = copyOf(file);
	let isBroken = false;
	let foreign;
	const putBack = () => {
		if (!isBroken) return;
		const now = readFileSync(file);
		if (!now.equals(broken) && !now.equals(original)) {
			foreign = `${copy}.changed`;
			writeFileSync(foreign, now, { mode: 0o600 });
		}
		writeFileSync(file, original);
		rmSync(copy, { force: true });
		isBroken = false;
	};
	const stop = (signal) => {
		for (const child of running) endTree(child.pid);
		putBack();
		rmSync(scratch, { recursive: true, force: true });
		console.error(`stopped by ${signal}; ${file} is as it was`);
		process.exit(SIGNALS[signal]);
	};
	for (const signal of Object.keys(SIGNALS)) process.on(signal, stop);
	try {
		for (const item of tests) {
			const before = await runOnce(item, { cwd, seconds, scratch });
			if (before.code !== 0) throw new NoProof(`${item.label} is red without any change (${before.timedOut ? `still running after ${seconds} s` : `exit ${before.code}`}), so it proves nothing:\n${before.tail}`);
		}
		if (!readFileSync(file).equals(original)) throw new NoProof(`${file} changed while the tests ran`);
		writeFileSync(copy, JSON.stringify({ file, pid: process.pid, scratch, sha256: hashOf(original), broken: hashOf(broken), original: original.toString("base64") }), { flag: "wx", mode: 0o600 });
		isBroken = true;
		writeFileSync(file, broken);
		const results = [];
		for (const item of tests) {
			const { code, timedOut, tail } = await runOnce(item, { cwd, seconds, scratch });
			results.push({ label: item.label, command: item.words, verdict: code === 0 ? "green" : "red", exit: code, timedOut, tail });
		}
		putBack();
		if (foreign !== undefined) throw new NoProof(`${file} changed while it was broken. It is as it was before; what stood there is in ${foreign}`);
		return { file, find, replace, sha256: hashOf(readFileSync(file)), results };
	} finally {
		putBack();
		rmSync(scratch, { recursive: true, force: true });
		for (const signal of Object.keys(SIGNALS)) process.off(signal, stop);
	}
}

const given = options();
if (given.file === undefined) quit("--file is missing");
const cwd = resolve(given.cwd);
const path = resolve(cwd, given.file);
if (!existsSync(path)) quit(`${path} does not exist`);
const file = realpathSync(path);
try {
	const recovered = recover(file);
	if (recovered) console.error(`put back ${file}, which a killed run had left broken`);
	if (given.restore) {
		if (!recovered) console.log(`nothing to put back for ${file}`);
	} else {
		if (!given.find) quit("--find is missing or empty");
		if (given.replace === undefined || given.replace === given.find) quit("--replace is missing or the same as --find");
		if (given.test.length === 0) quit("--test is missing");
		const seconds = Number(given.timeout);
		if (!(seconds > 0)) quit("--timeout needs a number of seconds");
		const proof = await prove({ file, find: given.find, replace: given.replace, tests: given.test.map(testOf), cwd, seconds });
		if (given.json) console.log(JSON.stringify(proof, null, 2));
		else {
			for (const { label, verdict, exit, timedOut } of proof.results) console.log(`${label}: ${verdict} (${timedOut ? `still running after ${seconds} s` : `exit ${exit}`})`);
			console.log(`put back ${file} (sha256 ${proof.sha256.slice(0, 12)})`);
		}
	}
} catch (error) {
	if (!(error instanceof NoProof)) throw error;
	console.error(`mutation-proof: ${error.message}`);
	process.exit(1);
}
