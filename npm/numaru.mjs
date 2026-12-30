#!/usr/bin/env node
// The npm package's only command: installs the bundle that lies beside this file below <home>/.numaru.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { requireSigned, untar, verifyBundle } from "./archive.mjs";
import { activate, homeEnv, installTarball, launcherName, runEngine } from "./install.mjs";

function engineVersion(home, command) {
	const found = runEngine(command, ["--version"], { encoding: "utf8", env: homeEnv(join(home, ".numaru", "engine")) });
	return found.trim().split(/\s+/).at(-1);
}

function managedEngine(root, command) {
	const own = join(root, "engine", ".mitdol");
	const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));
	return resolve(command).startsWith(own + sep) || real(command).startsWith(real(own) + sep);
}

/**
 * The installed engine has this package's engine number. Its installer cannot replace a version, so the
 * engine is kept only when it came from the same archive; other content under the same number is refused.
 */
function sameEngineContent(home, version, archive) {
	const record = join(home, ".numaru", "engine", "installed.json");
	const installed = existsSync(record) ? JSON.parse(readFileSync(record, "utf8"))[version] : undefined;
	if (installed === undefined) {
		console.log(`Note: the installed engine mitdol ${version} has no record of the archive it came from, so it cannot be compared with the engine of this package. It is kept as it is.`);
		return;
	}
	const packaged = createHash("sha256").update(archive).digest("hex");
	if (installed !== packaged)
		throw new Error(
			`This package holds an engine mitdol ${version} with different content than the installed mitdol ${version} (installed ${installed.slice(0, 12)}, package ${packaged.slice(0, 12)}). Nothing was changed. An engine version cannot be replaced by another one with the same number: install a package with a newer engine, or remove ${join(home, ".numaru", "engine")} and run this command again.`,
		);
}

const usage = "Usage: npx numaru [--home <folder>] [--engine-bin <path of an installed mitdol>] [--allow-unsigned]";
try {
	const { values } = parseArgs({
		options: {
			home: { type: "string", default: homedir() },
			"engine-bin": { type: "string" },
			"allow-unsigned": { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
		},
	});
	if (values.help) {
		console.log(usage);
	} else {
		const here = dirname(fileURLToPath(import.meta.url));
		const bundles = readdirSync(here).filter((name) => /^numaru-.*\.tgz$/.test(name));
		if (bundles.length !== 1) throw new Error("This numaru package is damaged: it must hold exactly one bundle.");
		// What the package says of itself is not signed: the version and the engine are those of the bundle.
		const bytes = readFileSync(join(here, bundles[0]));
		const bundle = verifyBundle(bytes);
		const { version } = bundle;
		if (bundles[0] !== `numaru-${version}.tgz`)
			throw new Error(`This numaru package is damaged: its bundle ${bundles[0]} holds numaru ${version}. Nothing was changed.`);
		const archive = [...bundle.files].find(([name]) => name.startsWith("engine/") && name.endsWith(".tgz"))?.[1];
		const engine = archive && JSON.parse(untar(archive).get("package/package.json").toString()).version;
		const home = resolve(values.home);
		const command = join(home, ".numaru", "bin", launcherName("nmr"));
		const root = join(home, ".numaru");
		const line = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim() : undefined);
		const current = line("current-version");
		const present = existsSync(join(root, "releases", version)) && existsSync(command);
		if (present && current === version) {
			console.log(`numaru ${version} is already installed: ${command}`);
		} else if (present && current !== undefined && line("engine-bin") !== undefined) {
			// After "nmr rollback" the release is still on disk but another one runs: make this one current again.
			requireSigned(bundle, values["allow-unsigned"]);
			const selected = values["engine-bin"] ?? line("engine-bin");
			if (engine && managedEngine(root, selected)) {
				sameEngineContent(home, engine, archive);
				const reported = engineVersion(home, selected);
				if (reported !== engine) throw new Error(`The installed mitdol launcher reports ${reported} instead of ${engine}. Nothing was changed.`);
			}
			console.log(`Switching from numaru ${current} to the installed numaru ${version} ...`);
			await activate(root, bundle, selected);
			writeFileSync(join(root, "previous-version"), current + "\n", { mode: 0o600 });
			console.log(`Current: ${command}`);
		} else {
			console.log(`Installing numaru ${version} below ${join(home, ".numaru")} ...`);
			const launcher = join(root, "engine", ".mitdol", "bin", launcherName("mitdol"));
			const kept = !values["engine-bin"] && engine && existsSync(launcher) && engineVersion(home, launcher) === engine ? launcher : undefined;
			if (kept) sameEngineContent(home, engine, archive);
			await installTarball(bytes, home, values["engine-bin"] ?? kept, { allowUnsigned: values["allow-unsigned"] });
			console.log(`Installed: ${command}`);
		}
		const path =
			process.platform === "win32"
				? `  set "PATH=${dirname(command)};%PATH%"      (cmd)\n  $env:PATH = "${dirname(command)};$env:PATH"   (PowerShell)`
				: `  export PATH="${dirname(command)}:$PATH"`;
		console.log(`\nTo use it in this terminal:\n${path}\n  nmr\n\nIn nmr, type /login to connect a model and /model to choose one.`);
	}
} catch (error) {
	console.error(`numaru: ${error instanceof Error ? error.message : String(error)}`);
	console.error(usage);
	process.exitCode = 1;
}
