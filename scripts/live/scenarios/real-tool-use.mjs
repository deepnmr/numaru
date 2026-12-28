import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld } from "../lib.mjs";

export default async function realToolUse(world) {
	await liveWorld(world);
	writeFileSync(join(world.work, "marker.txt"), "The marker is QUOKKA-5518.\n");
	const run = await askReal(world, "Read the file marker.txt in the current folder with your read tool and tell me the marker it contains.");
	checkRequestedModel(run);
	const reads = run.tools.filter((tool) => tool.toolName === "read" && tool.isError !== true);
	check(reads.length >= 1, `the model used the read tool: ${run.tools.map((tool) => tool.toolName).join(",")}`);
	check(run.text.includes("QUOKKA-5518"), `the answer uses the tool result: ${run.text.slice(0, 200)}`);
	console.log(`tools used: ${run.tools.map((tool) => tool.toolName).join(",")}; answered by ${run.answeredBy[0]}`);
}
