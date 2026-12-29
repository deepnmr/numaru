// A real model is asked for a graph over a small job: the graph stays as small as the job, and the result is checked
// by the session itself.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const names = ["install", "usage", "faq"];

export default async function realGraphSize(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	mkdirSync(join(world.work, "docs"), { recursive: true });
	for (const name of names) writeFileSync(join(world.work, "docs", `${name}.md`), `# ${name}\n\nRun \`shop start\` to begin.\n`);
	const index = join(world.work, "docs", "index.md");
	const { starts, tools } = await converse(
		world,
		"run mass ulw on this: the command `shop start` is now called `shop serve`. Fix the three pages in docs/, then write docs/index.md with one line for each page that says what it covers.",
		{ minutes: 12, busy: (events) => !events.some((event) => event.type === "message_end" && JSON.stringify(event.message).includes("claim, not a proof")) },
	);
	const graphs = starts.filter((call) => call.name === "workflow" && call.args.action === "start").map((call) => (typeof call.args.definition === "string" ? JSON.parse(call.args.definition) : call.args.definition));
	const sizes = graphs.map((graph) => graph.nodes.length);
	console.log(`NODES ${sizes.join("+")}: ${graphs.map((graph) => graph.nodes.map((node) => `${node.id}(${node.category ?? node.subagent_type})`).join(" ")).join(" | ")}`);
	check(tools.some((tool) => tool.name === "workflow" && !tool.failed), "a graph was started");
	for (const name of names) check(!readFileSync(join(world.work, "docs", `${name}.md`), "utf8").includes("shop start"), `${name}.md was corrected`);
	equal(names.filter((name) => !readFileSync(index, "utf8").includes(name)), [], "the index names every page");
	const ended = starts.findLastIndex((call) => call.name === "workflow" && call.args.action === "start");
	check(starts.slice(ended + 1).some((call) => call.name === "read" || call.name === "bash"), "the session looked at the result itself");
	check(sizes.reduce((sum, size) => sum + size, 0) <= 5, `a handful of nodes, not ${sizes.join("+")}`);
}
