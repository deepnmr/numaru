// The provider does not serve the model of the main session and says so in its own words; models.mainFallback takes over.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { askReal, liveWorld, mainModel } from "../lib.mjs";

export default async function realMainMissingModel(world) {
	await liveWorld(world);
	const file = join(world.agentDir(), "models.json");
	const stored = JSON.parse(readFileSync(file, "utf8"));
	const { models } = stored.providers.opencodex;
	const like = models.find((item) => item.id === "anthropic/claude-haiku-4-5");
	check(like, "the proxy lists the model to copy");
	models.push({ ...like, id: "anthropic/claude-haiku-0-1" });
	writeFileSync(file, JSON.stringify(stored));
	world.settings({ models: { mainFallback: [mainModel] } });
	const applied = await world.nmr(["models", "apply"]);
	check(applied.code === 0, applied.stderr);
	const run = await askReal(world, "Reply with exactly: PINEAPPLE-4242", { model: "opencodex/anthropic/claude-haiku-0-1" });
	console.log(JSON.stringify(run.fallbacks));
	check(run.code === 0 && run.text.includes("PINEAPPLE-4242"), `${run.code}: ${run.text} ${run.stderr.slice(-300)}`);
	check(run.fallbacks.length === 1 && run.fallbacks[0].reason === "model_not_found", "one switch, for the missing model");
}
