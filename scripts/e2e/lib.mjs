// Helpers for the scenarios that run numaru on the real engine.
// The engine binary comes from NUMARU_ENGINE_BIN. Every scenario gets its own HOME and project folder.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const scriptLayer = join(repoRoot, "scripts", "e2e", "layers", "script-model");
// Prefixes of the variables other agent products and model providers read. They never reach a scenario.
const strippedPrefixes = "kbsi omo pi senpi mitdol numaru nmr typesafe anthropic openai gemini google aws azure openrouter xai groq mistral herdr rezong";
const strip = new RegExp(`^(${strippedPrefixes.toUpperCase().split(" ").join("|")})_`);

const windows = process.platform === "win32";
/** The file name of a launcher: a batch file on Windows. */
export const launcherName = (command) => (windows ? `${command}.cmd` : command);
// cmd takes these as syntax; a launcher passes its arguments on with %*, where cmd reads them once more.
const meta = /([()\][%!^"`<>&|;, *?])/g;
const batchWord = (arg) => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`.replace(meta, "^$1").replace(meta, "^$1");

export function engineBin() {
	const bin = process.env.NUMARU_ENGINE_BIN ?? "";
	if (bin === "" || !existsSync(bin)) throw new Error("NUMARU_ENGINE_BIN must be the path of the engine executable");
	return bin;
}

/** The environment of a scenario process: agent and provider variables removed, HOME replaced. */
export function cleanEnv(home, extra = {}) {
	const env = {};
	for (const [key, value] of Object.entries(process.env)) if (!strip.test(key) && value !== undefined) env[key] = value;
	// os.homedir() reads USERPROFILE on Windows.
	return { ...env, HOME: home, ...(windows ? { USERPROFILE: home } : {}), ...extra };
}

/** spawn() that also starts a launcher on Windows: Node.js starts a batch file only through a shell. */
export function start(command, args, options) {
	return windows && /\.(?:cmd|bat)$/i.test(command)
		? spawn([command.replace(meta, "^$1"), ...args.map(batchWord)].join(" "), { ...options, shell: true })
		: spawn(command, args, options);
}

export function exec(command, args, { cwd, env, input, holdMs = 0, timeoutMs = 90_000 } = {}) {
	return new Promise((resolveExec) => {
		const child = start(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => (stdout += chunk));
		child.stderr.on("data", (chunk) => (stderr += chunk));
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		child.on("error", (error) => {
			clearTimeout(timer);
			resolveExec({ code: 127, stdout, stderr: `${stderr}${error.message}`, pid: child.pid });
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolveExec({ code: code ?? (signal === null ? 1 : 137), stdout, stderr, pid: child.pid });
		});
		if (holdMs === 0) child.stdin.end(input ?? "");
		else {
			child.stdin.write(input ?? "");
			setTimeout(() => child.stdin.end(), holdMs);
		}
	});
}

// Start the reader before triggering the writer. Bound it even if the writer never starts.
export function signalPipe(path) {
	execFileSync("mkfifo", [path]);
	return (timeoutMs) => exec("cat", [path], { timeoutMs });
}

export function parseEvents(stdout) {
	const events = [];
	for (const line of stdout.split("\n")) {
		if (!line.startsWith("{")) continue;
		try {
			events.push(JSON.parse(line));
		} catch {
			// not a JSON line: ignored on purpose, the scenario asserts on the events it needs
		}
	}
	return events;
}

/** Text of the last assistant message in an event list. */
export function lastAnswer(events) {
	const ends = events.filter((event) => event.type === "message_end" && event.message?.role === "assistant");
	const content = ends.at(-1)?.message?.content ?? [];
	return content.filter((part) => part.type === "text").map((part) => part.text).join("");
}

export class World {
	constructor(name) {
		this.name = name;
		// On Windows the temporary folder may be given in its short form (DONGHA~1), which no program answers with.
		this.root = (windows ? realpathSync.native : realpathSync)(mkdtempSync(join(tmpdir(), `numaru-e2e-${name}-`)));
		this.home = join(this.root, "home");
		this.work = join(this.root, "work");
		this.bin = join(this.root, "bin");
		this.scriptFile = join(this.root, "script.json");
		this.logFile = join(this.root, "model-log.jsonl");
		for (const dir of [this.home, this.work, this.bin]) mkdirSync(dir, { recursive: true });
		this.script([]);
		this.extraEnv = {};
	}

	env(extra = {}) {
		return cleanEnv(this.home, { NUMARU_E2E_SCRIPT: this.scriptFile, NUMARU_E2E_LOG: this.logFile, ...this.extraEnv, ...extra });
	}

	/**
	 * Links the numaru source tree (or another layer folder) as `nmr` into this world's bin folder. With NUMARU_E2E_PACKAGE, the
	 * folder of an unpacked npm package, the tree is not linked: numaru is installed from the package into this world's HOME.
	 */
	async link(layerDir = repoRoot) {
		const pkg = process.env.NUMARU_E2E_PACKAGE;
		if (pkg && layerDir === repoRoot) {
			const result = await exec(process.execPath, [join(pkg, "numaru.mjs"), "--home", this.home], { env: this.env(), cwd: this.work, timeoutMs: 180_000 });
			if (result.code !== 0) throw new Error(`install from ${pkg} failed: ${result.stdout}${result.stderr}`);
			this.nmrPath = join(this.home, ".numaru", "bin", launcherName("nmr"));
			return this.nmrPath;
		}
		const result = await exec(engineBin(), ["layer", "link", layerDir, "--bin-dir", this.bin], { env: this.env(), cwd: this.work });
		if (result.code !== 0) throw new Error(`layer link failed: ${result.stdout}${result.stderr}`);
		this.nmrPath = join(this.bin, launcherName("nmr"));
		return this.nmrPath;
	}

	script(rules) {
		writeFileSync(this.scriptFile, JSON.stringify({ rules }));
	}

	/** Runs `nmr` with raw arguments. */
	async nmr(args, options = {}) {
		if (this.nmrPath === undefined) await this.link();
		return exec(this.nmrPath, args, { cwd: options.cwd ?? this.work, env: this.env(options.env), input: options.input, holdMs: options.holdMs, timeoutMs: options.timeoutMs });
	}

	/** One headless conversation with the scripted model. Returns the parsed event list too. */
	async ask(prompt, options = {}) {
		const args = ["--layer", scriptLayer, "--trust-layer", "--print", "--mode", "json", "--model", options.model ?? "script/main", ...(options.args ?? []), prompt];
		const result = await this.nmr(args, options);
		const events = parseEvents(result.stdout);
		return { ...result, events, answer: lastAnswer(events) };
	}

	modelLog() {
		if (!existsSync(this.logFile)) return [];
		return readFileSync(this.logFile, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));
	}

	/** Writes numaru's layer settings file of this world (the file the engine reads for `api.settings`). */
	settings(values) {
		const dir = join(this.agentDir(), "layer-data", "numaru");
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, "settings.json"), JSON.stringify(values), { mode: 0o600 });
	}

	/** Names of the tools the scripted model was offered in its last request. */
	offeredTools() {
		return this.modelLog().filter((record) => record.kind === "request").at(-1)?.tools ?? [];
	}

	agentDir() {
		return join(this.home, ".numaru", "agent");
	}

	sessionFiles() {
		const dir = join(this.agentDir(), "sessions");
		if (!existsSync(dir)) return [];
		return readdirSync(dir, { recursive: true }).filter((file) => String(file).endsWith(".jsonl")).map((file) => join(dir, String(file)));
	}

	cleanup() {
		// Work in the background, such as the extraction of facts, may still be writing.
		rmSync(this.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
	}
}

export function check(condition, message) {
	if (!condition) throw new Error(`check failed: ${message}`);
}

export function equal(actual, expected, message) {
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new Error(`check failed: ${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
	}
}
