// The real provider refuses a model it does not serve, in its own words; the sub-agent goes on with the next of the list.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, childModel, liveWorld } from "../lib.mjs";

export default async function realChainGoesOn(world) {
	await liveWorld(world);
	const file = join(world.agentDir(), "models.json");
	const stored = JSON.parse(readFileSync(file, "utf8"));
	const { models } = stored.providers.opencodex;
	const gone = [];
	for (const [like, id] of [["anthropic/claude-haiku-4-5", "anthropic/claude-haiku-0-1"], ["gpt-6.1-sol", "gpt-0.1-sol"]]) {
		const model = models.find((item) => item.id === like);
		if (!model) continue;
		models.push({ ...model, id });
		gone.push(`opencodex/${id}`);
	}
	check(gone.length > 0, "the proxy lists a model to copy");
	writeFileSync(file, JSON.stringify(stored));
	for (const first of gone) {
		world.settings({ models: { categories: { quick: [first, childModel] } } });
		const run = await askReal(world, 'Call the task tool once with one task: category "quick", prompt "Reply with exactly: PINEAPPLE-4242". Wait for it, then tell me exactly what the sub-agent replied.');
		checkRequestedModel(run);
		const outcome = run.tools.find((tool) => tool.toolName === "task")?.result?.details?.outcomes?.[0] ?? run.tools.find((tool) => tool.toolName === "task")?.result?.details?.[0];
		console.log(`${first}: ${JSON.stringify(outcome?.attempts)}`);
		check(outcome?.state === "completed" && `${outcome.answered.provider}/${outcome.answered.id}` === childModel, `the next model answered: ${JSON.stringify(outcome)}`);
	}
}
