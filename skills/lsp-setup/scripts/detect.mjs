#!/usr/bin/env node
// Which languages a folder holds, which server numaru would start for each, whether that program is there,
// and the codetools entries still missing.
//   node detect.mjs [folder] [--json] [--snippet] [--settings <file>]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { locate, merged, route, settingsPath, storedServers } from "./common.mjs";
import { nativeTypeScript } from "../../../src/codetools/servers.ts";
import { languages, slowTimings } from "./servers.mjs";

const skipped = new Set(["node_modules", ".git", "dist", "build", ".next", "out", "target", ".venv", "venv", "vendor", ".cache", "__pycache__", ".turbo", "coverage"]);
const fileLimit = 50_000;
const byName = { Dockerfile: ".dockerfile", Containerfile: ".dockerfile" };

export function endings(root) {
	const found = new Set();
	const pending = [root];
	let counted = 0;
	while (pending.length) {
		const folder = pending.pop();
		let names;
		try {
			names = readdirSync(folder);
		} catch {
			continue;
		}
		for (const name of names) {
			if (counted >= fileLimit) return found;
			let info;
			try {
				info = statSync(join(folder, name));
			} catch {
				continue;
			}
			if (info.isDirectory()) {
				if (!skipped.has(name)) pending.push(join(folder, name));
			} else if (info.isFile()) {
				counted++;
				const ending = (byName[name] ?? extname(name)).toLowerCase();
				if (ending) found.add(ending);
			}
		}
	}
	return found;
}

const union = (...lists) => [...new Set(lists.flat())];

export function detect(root, file) {
	const { servers: stored, problems } = storedServers(file);
	const servers = merged(stored);
	const present = endings(root);
	const results = [];
	for (const entry of languages) {
		const found = entry.extensions.filter((ending) => present.has(ending));
		if (found.length === 0) continue;
		const current = servers[entry.key];
		const compiler = entry.key === "typescript" && !(entry.key in stored) ? nativeTypeScript(join(root, "any.ts"), root) : undefined;
		const located = compiler ? { path: compiler, onlyWhenTrusted: true } : current ? locate(current.command, root) : undefined;
		const routes = Object.fromEntries(found.map((ending) => [ending, route(servers, ending) ?? null]));
		const uncovered = found.filter((ending) => routes[ending] === null);
		const usable = entry.servers.find((server) => locate(server.command, root));
		const others = entry.servers.filter((server) => server.command !== current?.command && locate(server.command, root)).map((server) => server.command);
		let suggestion;
		if (!current) suggestion = { ...(usable ?? entry.servers[0]), extensions: entry.extensions };
		else if (!located && usable && usable.command !== current.command) suggestion = { ...usable, extensions: union(current.extensions, entry.extensions) };
		else if (uncovered.length) suggestion = { ...current, extensions: union(current.extensions, entry.extensions) };
		const recommended = entry.servers.find((server) => server.command === (suggestion ?? current)?.command) ?? entry.servers[0];
		results.push({
			language: entry.language,
			key: entry.key,
			reference: `references/${entry.reference ?? entry.language}.md`,
			found,
			state: entry.key in stored ? "settings" : current ? "numaru default" : "not set up",
			command: current?.command ?? null,
			located: located ?? null,
			install: located || (usable && suggestion?.command === usable.command) ? null : recommended.install,
			uncovered,
			routes,
			otherInstalled: others,
			suggestion: suggestion && { command: suggestion.command, args: suggestion.args, extensions: suggestion.extensions },
			slow: Boolean(entry.slow),
		});
	}
	return { root, settings: { path: file, exists: existsSync(file), problems, servers: Object.keys(stored) }, results };
}

function storedSection(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8")).codetools ?? {};
	} catch {
		return {};
	}
}

/** The codetools section after the suggestions, to be merged into the settings file by a person. */
export function snippet(report) {
	const proposals = report.results.filter((result) => result.suggestion);
	if (proposals.length === 0) return undefined;
	const section = storedSection(report.settings.path);
	const next = { ...section, servers: { ...section.servers, ...Object.fromEntries(proposals.map((result) => [result.key, result.suggestion])) } };
	if (proposals.some((result) => result.slow)) for (const [name, value] of Object.entries(slowTimings)) next[name] = Math.max(section[name] ?? 0, value);
	return { codetools: next };
}

function render(report) {
	const { settings } = report;
	const lines = [`LSP setup scan: ${report.root}`, `numaru settings: ${settings.path} (${settings.exists ? `own servers: ${settings.servers.join(", ") || "none"}` : "absent; numaru uses its defaults"})`];
	for (const problem of settings.problems) lines.push(`  PROBLEM ${problem}`);
	lines.push("");
	if (report.results.length === 0) return [...lines, "No language here that the skill knows a server for."].join("\n");
	for (const result of report.results) {
		const where = result.located ? `found ${result.located.path}${result.located.onlyWhenTrusted ? " (project; numaru uses it once the folder is trusted)" : ""}` : "NOT found";
		lines.push(`[${result.located ? "OK  " : result.command === null && result.otherInstalled.length ? "ADD " : "MISS"}] ${result.language.padEnd(11)} key=${result.key.padEnd(11)} ${result.command ?? "-"}  ${result.command ? where : "no server in numaru"}  ${result.state}`);
		if (result.install) lines.push(`        install: ${result.install}`);
		if (result.uncovered.length) lines.push(`        no server in numaru for: ${result.uncovered.join(" ")}`);
		for (const [ending, key] of Object.entries(result.routes)) if (key && key !== result.key) lines.push(`        ${ending} goes to the entry ${key}`);
		if (result.otherInstalled.length) lines.push(`        also installed: ${result.otherInstalled.join(", ")}`);
		if (result.suggestion) lines.push(`        to add: codetools.servers.${result.key} = ${JSON.stringify(result.suggestion)}`);
	}
	const missing = report.results.filter((result) => !result.located);
	lines.push("", missing.length ? `${missing.length} of ${report.results.length} language(s) without a usable server in numaru yet: ${missing.map((result) => result.language).join(", ")}` : `All ${report.results.length} server(s) found.`);
	lines.push("Next: references/<language>.md of the skill; entries to add come with --snippet and go into the settings file by hand.");
	return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
	const args = process.argv.slice(2);
	const at = args.indexOf("--settings");
	const file = settingsPath(at >= 0 ? args[at + 1] : undefined);
	const root = resolve(args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--settings") ?? process.cwd());
	if (!existsSync(root) || !statSync(root).isDirectory()) {
		process.stderr.write(`detect.mjs: not a folder: ${root}\n`);
		process.exit(2);
	}
	const report = detect(root, file);
	if (args.includes("--snippet")) process.stdout.write(`${JSON.stringify(snippet(report) ?? {}, null, "\t")}\n`);
	else if (args.includes("--json")) process.stdout.write(`${JSON.stringify({ ...report, snippet: snippet(report) ?? null }, null, 2)}\n`);
	else process.stdout.write(`${render(report)}\n`);
}
