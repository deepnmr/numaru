#!/usr/bin/env node
// GitHub from the command line, for an agent: one JSON answer on stdout, one JSON error on stderr.
//   node github.mjs <group> <command> [number] [--repo owner/name] [options]      --help at every level
// Without --repo the origin of the current folder counts. --pick a,b.c prints only these fields. Every option that takes text
// also exists as --<option>-file <path, or - for stdin>.
// Exit 0 done; `pr checks`, `pr wait` and `run wait`: 0 passed, 8 not finished, 1 anything else; 1 an error, 2 a wrong call.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createGitHub, GitHubError, redact, serialize } from "./wire.mjs";
import { commands, validate } from "./surface.mjs";
export { commands };

const wrong = (message, hint = "") => new GitHubError("usage", message, hint);
import { camel } from "./schema.mjs";

function convert(name, type, value) {
	if (Array.isArray(type)) {
		if (!type.includes(value) || value === "!") throw wrong(`--${name} takes ${type.filter((word) => word !== "!").join(", ")}`);
		return value;
	}
	if (type === "number") {
		if (!/^\d{1,15}$/.test(value)) throw wrong(`--${name} takes a whole number`);
		return Number(value);
	}
	if (type !== "json") return value;
	try {
		return JSON.parse(value);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		throw wrong(`--${name} is not JSON`);
	}
}

/** The arguments of one command as an object, or a usage error that names what was wrong. */
export function parseArguments(command, words, read = (path) => readFileSync(path === "-" ? 0 : path, "utf8")) {
	const options = { repo: "text", pick: "text", ...(command.number ? { number: "number" } : {}), ...command.options };
	const args = {};
	const plain = [];
	for (let at = 0; at < words.length; at++) {
		if (!words[at].startsWith("--")) {
			plain.push(words[at]);
			continue;
		}
		const [, given, inline] = /^--([^=]*)(?:=([\s\S]*))?$/.exec(words[at]);
		const fromFile = !(given in options) && given.endsWith("-file");
		const name = fromFile ? given.slice(0, -5) : given;
		const type = Object.hasOwn(options, name) ? options[name] : undefined;
		const kind = typeof type === "string" ? type.replace("!", "") : type;
		if (!type || (fromFile && kind !== "text" && kind !== "json")) throw wrong("unknown option", `options: ${Object.keys(options).map((option) => `--${option}`).join(" ")}`);
		if (kind === "flag") {
			if (inline !== undefined) throw wrong(`--${name} takes no value`);
			args[camel(name)] = true;
			continue;
		}
		const value = inline ?? words[++at];
		if (value === undefined) throw wrong(`--${given} needs a value`);
		if (kind === "list") (args[camel(name)] ??= []).push(...(name === "input" || name === "query" ? [value] : value.split(",")));
		else args[camel(name)] = convert(name, kind, fromFile ? read(value) : value);
	}
	const [first, ...rest] = plain;
	if (command.number && first !== undefined) {
		if (args.number !== undefined) throw wrong("give the number only once");
		const page = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues|actions\/runs)\/(\d+)(?=[/?#]|$)/.exec(first);
		if (page && !command.pageTypes?.includes(page[2])) throw wrong("this command does not accept that resource URL");
		args.number = convert("number", "number", page?.[3] ?? first.replace(/^#/, ""));
		if (page) args.repo ??= page[1];
	} else if (command.word && first !== undefined) args[command.word] = first;
	if (rest.length || (first !== undefined && !command.number && !command.word)) throw wrong("unexpected positional argument", "put texts with spaces in quotes");
	if (command.number === true && !args.number) throw wrong("the number is missing");
	if (command.word && !args[command.word]) throw wrong(`the ${command.word} is missing`);
	for (const [name, type] of Object.entries(options)) if ((type.includes("!") || (typeof type === "string" && type.endsWith("!"))) && args[camel(name)] === undefined) throw wrong(`--${name} is missing`);
	return args;
}

/** Only the named fields. In a list each entry is cut in the same way. */
export function pick(value, paths) {
	if (Array.isArray(value)) return value.map((entry) => pick(entry, paths));
	if (value === null || typeof value !== "object") return value;
	const parts = new Map();
	for (const path of paths) {
		const [first, ...rest] = path.split(".");
		parts.set(first, [...(parts.get(first) ?? []), ...(rest.length ? [rest.join(".")] : [])]);
	}
	return Object.fromEntries([...parts].map(([name, deeper]) => [name, deeper.length ? pick(value[name] ?? null, deeper) : (value[name] ?? null)]));
}

const shown = (name, type) => (type === "flag" ? `--${name}` : Array.isArray(type) ? `--${name} ${type.filter((word) => word !== "!").join("|")}` : `--${name} <${type.replace("!", "")}>`);

export function help(group, name) {
	const line = ([command, { about }]) => `  ${command.padEnd(14)} ${about}`;
	if (group === "mcp") return "github.mjs mcp [--read-only] (stdio; read-only)";
	const chosen = Object.hasOwn(commands, group) && Object.hasOwn(commands[group], name) && commands[group][name];
	if (chosen) {
		const options = Object.entries(chosen.options ?? {}).map(([option, type]) => (type.includes("!") ? shown(option, type) : `[${shown(option, type)}]`));
		return `github.mjs ${group} ${name}${chosen.number ? (chosen.number === true ? " <number>" : " [number]") : chosen.word ? ` <${chosen.word}>` : ""} ${[...options, "[--repo owner/name]", "[--pick a,b.c]"].join(" ")}\n${chosen.about}`;
	}
	if (Object.hasOwn(commands, group)) return `github.mjs ${group} <command>\n${Object.entries(commands[group]).map(line).join("\n")}`;
	return `github.mjs <group> <command> [number] [--repo owner/name] [--pick a,b.c] [options]\n${Object.entries(commands).map(([entry, list]) => `${entry}\n${Object.entries(list).map(line).join("\n")}`).join("\n")}`;
}

/** Runs one call and says what to print and how to end. */
export async function main(words, make = createGitHub) {
	const [group, name] = words;
	if (words.length === 0 || words.includes("--help") || words.includes("-h")) return { out: help(group, name), code: 0 };
	let gh;
	try {
		const command = Object.hasOwn(commands, group) && name !== undefined && Object.hasOwn(commands[group], name) ? commands[group][name] : undefined;
		if (!command) throw wrong("unknown command", `see github.mjs ${Object.hasOwn(commands, group) ? `${group} ` : ""}--help`);
		const { pick: fields, ...args } = parseArguments(command, words.slice(2));
		validate(command, args);
		gh = make();
		const result = await command.run(gh, args);
		const safe = JSON.parse(gh.serialize(result));
		return { out: JSON.stringify(fields ? pick(safe, fields.split(",")) : safe, null, 2), code: command.exit?.(result) ?? 0 };
	} catch (error) {
		const failure = { error: { kind: error.kind ?? "error", message: error instanceof GitHubError ? error.message : "GitHub command failed", hint: error.hint || undefined } };
		return { err: gh ? gh.serialize(failure, 2) : serialize(failure, redact, 2), code: error.kind === "usage" ? 2 : 1 };
	}
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (process.argv[2] === "mcp" && !process.argv.includes("--help")) {
		const { serve } = await import("./mcp.mjs");
		await serve(process.argv.slice(3));
	} else {
		const { out, err, code } = await main(process.argv.slice(2));
		if (out !== undefined) process.stdout.write(`${out}\n`);
		if (err !== undefined) process.stderr.write(`${err}\n`);
		process.exitCode = code;
	}
}
