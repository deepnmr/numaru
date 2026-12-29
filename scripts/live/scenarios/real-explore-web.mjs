// A read-only helper with a real model reads the project and a public page in one task, and names both sources.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, childModel, liveWorld } from "../lib.mjs";

export default async function realExploreWeb(world) {
	await liveWorld(world);
	world.settings({ models: { categories: { default: [childModel] } } });
	writeFileSync(join(world.work, "address.ts"), "export const homePage = 'https://example.com/';\n");
	const run = await askReal(world, 'Call the task tool once with one task: agent "explore", prompt "Find the constant homePage in this project, fetch that page, and report the text of its main heading." Then tell me what the helper replied, with its sources. Do not search or fetch yourself.');
	checkRequestedModel(run);
	const outcome = run.tools.filter((tool) => tool.toolName === "task").flatMap((call) => call.result?.details?.outcomes ?? call.result?.details ?? [])[0];
	check(outcome?.state === "completed", `the helper ended: ${JSON.stringify(outcome).slice(0, 400)}`);
	check(outcome.text.includes("Example Domain"), `the helper read the page: ${outcome.text.slice(0, 600)}`);
	check(outcome.text.includes("address.ts") && outcome.text.includes("example.com"), `the helper names its sources: ${outcome.text.slice(0, 600)}`);
	console.log(`helper: ${outcome.text.trim().slice(0, 600)}`);
}
