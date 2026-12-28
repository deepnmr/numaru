import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld } from "../lib.mjs";

export default async function childInstructionsReal(world) {
	await liveWorld(world);
	world.settings({ trustedWorkspaces: [realpathSync(world.work)] });
	// An instruction file in the work folder: the parent reads it, a sub-agent must not.
	writeFileSync(join(world.work, "AGENTS.md"), "Project rule: end every answer you give with the token ZEBRA-9.\n");
	// An agent definition: its text must reach the sub-agent.
	mkdirSync(join(world.work, ".numaru", "agents"), { recursive: true });
	writeFileSync(
		join(world.work, ".numaru", "agents", "marker.md"),
		"---\nname: marker\ndescription: Test agent that marks its answers\ncategory: default\ntools: [read]\nreadOnly: true\n---\nEnd every answer you give with the token OKAPI-3.\n",
	);
	const run = await askReal(world, 'Call the task tool once with one task: agent "marker", prompt "Say hello in three words." Then show me the sub-agent\'s reply.');
	checkRequestedModel(run);
	const call = run.tools.find((tool) => tool.toolName === "task");
	const details = call?.result?.details;
	const outcome = (details?.outcomes ?? details ?? [])[0];
	check(outcome?.state === "completed", `the sub-agent completed: ${JSON.stringify(call?.result ?? {}).slice(0, 300)}`);
	const reply = String(outcome.text);
	check(reply.includes("OKAPI-3"), `the agent definition's instruction reached the sub-agent: ${reply.slice(0, 160)}`);
	check(!reply.includes("ZEBRA-9"), `the work folder's AGENTS.md did not reach the sub-agent: ${reply.slice(0, 160)}`);
	console.log(`sub-agent reply: ${reply.trim().slice(0, 80)}`);
}
