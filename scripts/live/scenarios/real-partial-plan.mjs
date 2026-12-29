// A real model carries out a plan that holds a blocked row: it does the open work, and ends the goal as blocked
// instead of calling the plan a success.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

export default async function realPartialPlan(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const plans = join(world.work, ".numaru", "plans");
	mkdirSync(plans, { recursive: true });
	writeFileSync(
		join(plans, "greet.md"),
		"# Greeting\n\nTwo small files, no helpers needed.\n\n## TODOs\n- [ ] 1. Write hello.txt with the single line `hello`\n- [~] 2. Publish hello.txt to the company server (blocked: no account on the server)\n\n## Final Verification Wave\n- [ ] F1. `cat hello.txt` prints hello\n",
	);
	const { starts, tools, answer } = await converse(world, "/skill:ulw-execute Register the goal with goal_set first, then carry out the plan greet.", { minutes: 8 });
	equal(readFileSync(join(world.work, "hello.txt"), "utf8").trim(), "hello", "the open row was done");
	const file = join(world.work, ".numaru", "ulw-execute", "works.json");
	check(existsSync(file), "the plan was taken up");
	const { works } = JSON.parse(readFileSync(file, "utf8"));
	check(works.at(-1).status === "completed" && works.at(-1).unmet?.length === 1, `closed with its unmet row: ${JSON.stringify(works)}`);
	const ends = starts.filter((call) => call.name === "goal_update").map((call) => call.args.state);
	console.log(`goal_update: ${ends.join(", ") || "none"}`);
	check(ends.length > 0 && ends.every((state) => state === "blocked"), "the goal was not called complete");
	check(tools.some((tool) => tool.name === "goal_update" && !tool.failed), "the goal ended as blocked");
	check(/publish|server/i.test(answer), "the report names what is missing");
}
