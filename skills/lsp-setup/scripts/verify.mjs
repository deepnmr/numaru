#!/usr/bin/env node
// Starts the server numaru would start for a file, with numaru's own client, opens the file and waits for diagnostics.
//   node verify.mjs <file> [--timeout=60000] [--wait=10000] [--settings=<file>] [--root=<folder>]
// Exit: 0 OK, 1 FAIL, 2 wrong call, 3 SKIP (numaru has no server for this ending).
import { existsSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection } from "../../../src/codetools/connection.ts";
import { launchFor, MissingServer } from "../../../src/codetools/servers.ts";
import { merged, route, settingsPath, storedServers } from "./common.mjs";
import { languages } from "./servers.mjs";

const severities = ["", "error", "warning", "information", "hint"];
const option = (args, name, fallback) => {
	const found = args.find((arg) => arg.startsWith(`--${name}=`));
	return found === undefined ? fallback : found.slice(name.length + 3);
};
const milliseconds = (text, fallback) => {
	const value = Number.parseInt(text ?? "", 10);
	return Number.isFinite(value) && value > 0 ? value : fallback;
};

export async function verify(file, { timeout = 60_000, wait = 10_000, settings, root = process.cwd() } = {}) {
	const { servers: stored, problems } = storedServers(settingsPath(settings));
	if (problems.length) return { code: 1, text: `FAIL ${file}: the settings would not be accepted\n${problems.join("\n")}` };
	const servers = merged(stored);
	const key = route(servers, extname(file));
	if (!key) return { code: 3, text: `SKIP ${file}: numaru has no server for "${extname(file) || "(no ending)"}". node detect.mjs --snippet names the entry to add.` };
	const server = servers[key];
	root = realpathSync(root);
	const real = realpathSync(file);
	let launch;
	try {
		launch = launchFor(key, server, real, root);
	} catch (error) {
		if (!(error instanceof MissingServer)) throw error;
		const hint = languages.find((entry) => entry.key === key)?.servers.find((item) => item.command === server.command)?.install;
		return { code: 1, text: `FAIL ${file}: language server not installed (${server.command}, entry ${key})${hint ? `\ninstall: ${hint}` : ""}` };
	}
	const connection = new Connection(launch, root, timeout);
	try {
		await connection.initialize(launch, root);
		const report = await connection.diagnose(connection.open(real, key), wait);
		const name = relative(root, real) || file;
		const lines = report.items.map((item) => `${name}:${item.range.start.line + 1}:${item.range.start.character + 1} ${severities[item.severity ?? 1] ?? "unknown"} ${item.message}`);
		const where = `${[launch.command, ...launch.args].join(" ")}, entry ${key}${launch.command.startsWith(join(root, "node_modules")) ? ", from the project: numaru uses it once the folder is trusted" : ""}`;
		const said = report.state === "confirmed" ? `${report.items.length} diagnostic(s)` : `no diagnostics within ${wait} ms; numaru waits codetools.diagnosticsWaitMs for them`;
		return { code: 0, text: [`OK ${file}: the server answered (${where}); ${said}`, ...lines].join("\n") };
	} catch (error) {
		return { code: 1, text: `FAIL ${file}: ${error instanceof Error ? error.message : String(error)} (${server.command}, entry ${key})` };
	} finally {
		await connection.client.stop();
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
	const args = process.argv.slice(2);
	const file = args.find((arg) => !arg.startsWith("--"));
	if (file === undefined) {
		process.stderr.write("usage: node verify.mjs <file> [--timeout=ms] [--wait=ms] [--settings=file] [--root=folder]\n");
		process.exit(2);
	}
	if (!existsSync(file) || !statSync(file).isFile()) {
		process.stderr.write(`verify.mjs: not a file: ${file}\n`);
		process.exit(2);
	}
	const result = await verify(resolve(file), {
		timeout: milliseconds(option(args, "timeout"), 60_000),
		wait: milliseconds(option(args, "wait"), 10_000),
		settings: option(args, "settings"),
		root: resolve(option(args, "root", process.cwd())),
	});
	process.stdout.write(`${result.text}\n`);
	process.exit(result.code);
}
