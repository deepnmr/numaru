// A real model carries out a plan with --light: the rows close without a review of each, and one check at the end
// covers the whole plan.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

export default async function realLightPlan(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const plans = join(world.work, ".numaru", "plans");
	mkdirSync(plans, { recursive: true });
	const plan = join(plans, "greet.md");
	writeFileSync(
		plan,
		"# Greeting\n\n## TODOs\n- [ ] 1. Write hello.sh, which prints `hello <name>` for its first argument\n- [ ] 2. Write bye.sh, which prints `bye <name>` for its first argument\n- [ ] 3. Write both.sh, which runs the two others with its first argument (after 1 and 2)\n\n## Final Verification Wave\n- [ ] F1. `sh both.sh Ann` prints `hello Ann` and `bye Ann`\n",
	);
	const { starts, tools } = await converse(world, "/ulw-execute greet --light", { minutes: 12, busy: () => /- \[ \]/.test(readFileSync(plan, "utf8")) });
	check(starts.some((call) => call.name === "ulw_work" && call.args.op === "start" && call.args.light === true), "the plan was taken up as a light one");
	const { works } = JSON.parse(readFileSync(join(world.work, ".numaru", "ulw-execute", "works.json"), "utf8"));
	check(works.at(-1).light === true && works.at(-1).status === "completed" && !works.at(-1).unmet, `closed: ${JSON.stringify(works)}`);
	equal((readFileSync(plan, "utf8").match(/- \[x\]/g) ?? []).length, 4, "every row is done");
	const reviews = starts.filter((call) => call.name === "task").flatMap((call) => (typeof call.args.tasks === "string" ? JSON.parse(call.args.tasks) : call.args.tasks)).filter((item) => item.agent === "review" || item.category === "review").length;
	const notes = starts.filter((call) => call.name === "ulw_work" && call.args.op === "note").length;
	console.log(`reviews: ${reviews}, notes: ${notes}`);
	equal(reviews, 0, "no row was reviewed on its own");
	check(notes >= 1 && notes <= 2, `one check was recorded, not one for each row: ${notes}`);
	check(starts.some((call) => call.name === "bash" && String(call.args.command).includes("both.sh")) && tools.length > 0, "the scenario was run");
}
