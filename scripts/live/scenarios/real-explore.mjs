// A read-only helper with a real model finds something with shell commands, and leaves the folder as it was.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, childModel, liveWorld } from "../lib.mjs";

export default async function realExplore(world) {
	await liveWorld(world);
	world.settings({ models: { categories: { default: [childModel] } } });
	for (const part of ["one", "two", "three"]) {
		mkdirSync(join(world.work, part));
		writeFileSync(join(world.work, part, "code.ts"), part === "two" ? "export const secretWord = 'QUINCE-77';\n" : "export {};\n");
	}
	const before = readdirSync(world.work, { recursive: true }).sort().join();
	const run = await askReal(world, 'Call the task tool once with one task: agent "explore", prompt "Search the .ts files below the current folder with shell commands for the constant secretWord. Reply with its value and its file." Then tell me what the helper replied. Do not search yourself.');
	checkRequestedModel(run);
	const outcome = run.tools.filter((tool) => tool.toolName === "task").flatMap((call) => call.result?.details?.outcomes ?? call.result?.details ?? [])[0];
	check(outcome?.state === "completed", `the helper ended: ${JSON.stringify(outcome).slice(0, 400)}`);
	check(outcome.text.includes("QUINCE-77") && outcome.text.includes("two"), `the helper found it: ${outcome.text.slice(0, 400)}`);
	check(readdirSync(world.work, { recursive: true }).sort().join() === before, "the folder is unchanged");
	console.log(`helper: ${outcome.text.trim().slice(0, 200)}`);
}
