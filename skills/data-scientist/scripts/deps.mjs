#!/usr/bin/env node
// node deps.mjs py [python]   installs polars and pyarrow (and duckdb, numpy, matplotlib when that python
//                             lacks them) into a cache folder for that python's version; prints the folder.
// node deps.mjs js            installs @duckdb/node-api into the cache; prints the file to import().
// The only line on stdout is the path; progress goes to stderr. A second run installs nothing.
// The cache is $NUMARU_DATA_CACHE, else ~/.cache/numaru-data-scientist. No interpreter, project or global prefix is changed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const cache = process.env.NUMARU_DATA_CACHE || join(homedir(), ".cache", "numaru-data-scientist");
const say = (text) => process.stderr.write(`[deps] ${text}\n`);
const stop = (text) => {
	say(text);
	process.exit(1);
};
const found = (command) => spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0;
const run = (command, args) => {
	say(`${command} ${args.join(" ")}`);
	const done = spawnSync(command, args, { stdio: ["ignore", process.stderr, process.stderr] });
	if (done.status !== 0) stop(`${command} failed with ${done.status ?? done.signal ?? done.error?.message}`);
};

function python(interpreter = "python3") {
	const probe = spawnSync(interpreter, ["-c", "import sys, importlib.util as u; print(f'cp{sys.version_info[0]}{sys.version_info[1]}'); print(' '.join(m for m in ('duckdb', 'numpy', 'matplotlib') if u.find_spec(m) is None))"], { encoding: "utf8" });
	if (probe.status !== 0) stop(`${interpreter} is not a working python interpreter${probe.error ? ` (${probe.error.message})` : ""}`);
	const [tag, missing = ""] = probe.stdout.split("\n");
	const site = join(cache, `py-${tag}`);
	const wanted = ["polars", "pyarrow", ...missing.split(" ").filter(Boolean)].filter((name) => !existsSync(join(site, name)));
	if (wanted.length > 0) {
		mkdirSync(site, { recursive: true });
		say(`installing ${wanted.join(", ")} for ${tag} into ${site}`);
		if (found("uv")) run("uv", ["pip", "install", "--python", interpreter, "--target", site, ...wanted]);
		else run(interpreter, ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--target", site, ...wanted]);
	}
	if (!existsSync(join(site, "polars"))) stop(`the install finished but ${join(site, "polars")} is missing`);
	return site;
}

function javascript() {
	const folder = join(cache, "js");
	const resolve = () => {
		try {
			return createRequire(join(folder, "package.json")).resolve("@duckdb/node-api");
		} catch {
			return undefined;
		}
	};
	if (resolve() === undefined) {
		mkdirSync(folder, { recursive: true });
		if (!existsSync(join(folder, "package.json"))) writeFileSync(join(folder, "package.json"), '{"name":"numaru-data-scientist-cache","private":true}\n');
		say(`installing @duckdb/node-api into ${folder}`);
		if (found("npm")) run("npm", ["install", "--prefix", folder, "--no-audit", "--no-fund", "--loglevel=error", "@duckdb/node-api"]);
		else if (found("bun")) run("bun", ["add", "--cwd", folder, "@duckdb/node-api"]);
		else stop("neither npm nor bun was found; use the Python lane");
	}
	const entry = resolve();
	if (entry === undefined) stop(`the install finished but @duckdb/node-api cannot be resolved in ${folder}`);
	return entry;
}

const [lane, interpreter] = process.argv.slice(2);
if (lane === "py") console.log(python(interpreter));
else if (lane === "js") console.log(javascript());
else stop("usage: deps.mjs py [python] | deps.mjs js");
