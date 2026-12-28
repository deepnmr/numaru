import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld, mainModel } from "../lib.mjs";

export default async function realAnswer(world) {
	await liveWorld(world);
	const run = await askReal(world, "Reply with exactly this and nothing else: NUMARU-OK-7421");
	checkRequestedModel(run);
	check(run.text.includes("NUMARU-OK-7421"), `unexpected answer: ${run.text.slice(0, 200)}`);
	console.log(`answered by ${run.answeredBy[0]} (requested ${mainModel}): ${run.text.trim().slice(0, 60)}`);
}
