#!/usr/bin/env node
// node scripts/e2e/run.mjs <scenario>... | --all | --list
// Each scenario is scripts/e2e/scenarios/<name>.mjs with a default export `async (world) => void` that throws on failure.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { engineBin, repoRoot, World } from "./lib.mjs";

// scripts/live/run.mjs reuses this runner for the scenarios that need a real model or the real network.
const dir = process.env.NUMARU_SCENARIO_DIR ?? join(repoRoot, "scripts", "e2e", "scenarios");
const all = existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith(".mjs")).map((file) => file.slice(0, -4)).sort() : [];
const args = process.argv.slice(2);
if (args.includes("--list")) {
	console.log(all.join("\n"));
	process.exit(0);
}
const names = args.includes("--all") ? all : args.filter((arg) => !arg.startsWith("--"));
if (names.length === 0) {
	console.error("no scenario given");
	process.exit(2);
}
engineBin();
/** Windows does not remove a folder a process still works in; elsewhere a folder that stays ends the run. */
function cleanup(world) {
	if (process.platform !== "win32") return world.cleanup();
	try {
		world.cleanup();
	} catch (error) {
		console.log(`left behind ${world.root}: ${error instanceof Error ? error.message : String(error)}`);
	}
}
let failed = 0;
for (const name of names) {
	const file = join(dir, `${name}.mjs`);
	if (!existsSync(file)) {
		console.log(`FAIL ${name}: no such scenario`);
		failed++;
		continue;
	}
	const world = new World(name);
	const started = Date.now();
	try {
		const scenario = (await import(pathToFileURL(file).href)).default;
		await scenario(world);
		console.log(`PASS ${name} (${Date.now() - started} ms)`);
	} catch (error) {
		failed++;
		console.log(`FAIL ${name}: ${error instanceof Error ? error.stack : String(error)}`);
	} finally {
		if (process.env.NUMARU_E2E_KEEP !== "1") cleanup(world);
		else console.log(`kept ${world.root}`);
	}
}
console.log(`scenarios: ${names.length}, failed: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
