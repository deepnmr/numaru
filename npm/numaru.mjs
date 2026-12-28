#!/usr/bin/env node
// The npm package's only command: installs the bundle that lies beside this file below <home>/.numaru.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { verifyBundle } from "./archive.mjs";
import { activate, installTarball } from "./install.mjs";

/** The engine an earlier installation left, when it is the version of this package; its installer refuses to install it twice. */
function installedEngine(home, version) {
	const command = join(home, ".numaru", "engine", ".mitdol", "bin", "mitdol");
	if (!existsSync(command)) return undefined;
	const found = execFileSync(command, ["--version"], { encoding: "utf8", env: { ...process.env, HOME: join(home, ".numaru", "engine") } });
	return found.trim().split(/\s+/).at(-1) === version ? command : undefined;
}

/**
 * The installed engine has this package's engine number. Its installer cannot replace a version, so the
 * engine is kept only when it came from the same archive; other content under the same number is refused.
 */
function sameEngineContent(home, version, bundle) {
	const archive = [...verifyBundle(readFileSync(bundle)).files].find(([name]) => name.startsWith("engine/") && name.endsWith(".tgz"));
	if (!archive) return;
	const record = join(home, ".numaru", "engine", "installed.json");
	const installed = existsSync(record) ? JSON.parse(readFileSync(record, "utf8"))[version] : undefined;
	if (installed === undefined) {
		console.log(`Note: the installed engine mitdol ${version} has no record of the archive it came from, so it cannot be compared with the engine of this package. It is kept as it is.`);
		return;
	}
	const packaged = createHash("sha256").update(archive[1]).digest("hex");
	if (installed !== packaged)
		throw new Error(
			`This package holds an engine mitdol ${version} with different content than the installed mitdol ${version} (installed ${installed.slice(0, 12)}, package ${packaged.slice(0, 12)}). Nothing was changed. An engine version cannot be replaced by another one with the same number: install a package with a newer engine, or remove ${join(home, ".numaru", "engine")} and run this command again.`,
		);
}

const usage = "Usage: npx numaru [--home <folder>] [--engine-bin <path of an installed mitdol>]";
try {
	const { values } = parseArgs({
		options: {
			home: { type: "string", default: homedir() },
			"engine-bin": { type: "string" },
			help: { type: "boolean", short: "h", default: false },
		},
	});
	if (values.help) {
		console.log(usage);
	} else {
		if (process.platform === "win32") throw new Error("Windows is not supported yet. See docs/KNOWN-LIMITS.md in the numaru repository.");
		const here = dirname(fileURLToPath(import.meta.url));
		const bundles = readdirSync(here).filter((name) => /^numaru-.*\.tgz$/.test(name));
		if (bundles.length !== 1) throw new Error("This numaru package is damaged: it must hold exactly one bundle.");
		const version = bundles[0].slice("numaru-".length, -".tgz".length);
		const { engine } = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).config;
		const home = resolve(values.home);
		const command = join(home, ".numaru", "bin", "nmr");
		const root = join(home, ".numaru");
		const line = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim() : undefined);
		const current = line("current-version");
		const present = existsSync(join(root, "releases", version)) && existsSync(command);
		if (present && current === version) {
			console.log(`numaru ${version} is already installed: ${command}`);
		} else if (present && current !== undefined && line("engine-bin") !== undefined) {
			// After "nmr rollback" the release is still on disk but another one runs: make this one current again.
			console.log(`Switching from numaru ${current} to the installed numaru ${version} ...`);
			await activate(root, version, values["engine-bin"] ?? line("engine-bin"));
			writeFileSync(join(root, "previous-version"), current + "\n", { mode: 0o600 });
			console.log(`Current: ${command}`);
		} else {
			console.log(`Installing numaru ${version} below ${join(home, ".numaru")} ...`);
			const kept = values["engine-bin"] ? undefined : installedEngine(home, engine);
			if (kept) sameEngineContent(home, engine, join(here, bundles[0]));
			await installTarball(join(here, bundles[0]), home, values["engine-bin"] ?? kept);
			console.log(`Installed: ${command}`);
		}
		console.log(`\nTo use it in this terminal:\n  export PATH="${dirname(command)}:$PATH"\n  nmr\n\nIn nmr, type /login to connect a model and /model to choose one.`);
	}
} catch (error) {
	console.error(`numaru: ${error instanceof Error ? error.message : String(error)}`);
	console.error(usage);
	process.exitCode = 1;
}
