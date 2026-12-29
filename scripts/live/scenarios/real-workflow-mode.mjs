// A real model is told in plain words to run mass-ulw: it reads the procedure first and does the work as a graph.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

export default async function realWorkflowMode(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const file = join(world.work, "both.txt");
	const { starts, tools } = await converse(
		world,
		"run mass ulw on this: write one.txt with the word one and two.txt with the word two, then join both into both.txt, one word per line.",
		{ minutes: 10, busy: () => !existsSync(file) },
	);
	console.log(starts.map((call) => `${call.name} ${JSON.stringify(call.args).slice(0, 160)}`).join("\n"));
	const graph = starts.findIndex((call) => call.name === "workflow" && call.args.action === "start");
	const read = (name) => starts.findIndex((call) => call.name === "read" && String(call.args.path).endsWith(`mass-ulw/${name}`));
	check(graph >= 0 && tools.some((tool) => tool.name === "workflow" && !tool.failed), "a graph was started");
	check([read("SKILL.md"), read("references/planning.md")].every((at) => at >= 0 && at < graph), "both files were read before it");
	check(/one\s+two/.test(readFileSync(file, "utf8")), "the graph did the work");
}
