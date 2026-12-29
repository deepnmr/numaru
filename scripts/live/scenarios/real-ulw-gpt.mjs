// A real GPT model under ultrawork fixes a small defect: it opens with the line of the mode, proves the fix by running
// the test, and commits nothing it was not asked to. Prints which text of the rules it got and what it did, so the two
// texts can be compared (NUMARU_LIVE_MODEL=opencodex/gpt-6.2-sol).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../../e2e/lib.mjs";
import { liveWorld, mainModel } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

export default async function realUlwGpt(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const git = (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: world.work, encoding: "utf8" });
	git("init", "-q", "-b", "trunk");
	writeFileSync(join(world.work, "sum.js"), "export const sum = (a, b) => a - b;\n");
	writeFileSync(join(world.work, "test.js"), 'import assert from "node:assert";\nimport { sum } from "./sum.js";\nassert.equal(sum(2, 3), 5);\nassert.equal(sum(-1, 1), 0);\nconsole.log("ok");\n');
	writeFileSync(join(world.work, "package.json"), '{ "type": "module" }\n');
	git("add", ".");
	git("commit", "-qm", "first");

	const { starts, answer, events } = await converse(world, "ulw sum.js gives wrong results; fix it so that `node test.js` passes.", { minutes: 12 });
	const names = starts.map((call) => call.name);
	const count = (name) => names.filter((item) => item === name).length;
	const folders = existsSync(join(world.work, ".numaru", "ulw")) ? readdirSync(join(world.work, ".numaru", "ulw")) : [];
	const plans = existsSync(join(world.work, ".numaru", "plans")) ? readdirSync(join(world.work, ".numaru", "plans")) : [];
	const ran = starts.filter((call) => call.name === "bash" && /node\s+test\.js/.test(String(call.args?.command ?? ""))).length;
	const passes = spawnSync("node", ["test.js"], { cwd: world.work, encoding: "utf8" }).status === 0;
	const commits = git("rev-list", "--count", "HEAD").trim();
	const all = JSON.stringify(events);
	const replies = events
		.filter((event) => event.type === "message_end" && event.message?.role === "assistant")
		.map((event) => event.message.content.map((part) => part.text ?? "").join(""))
		.filter((text) => text.trim() !== "");
	console.log(
		JSON.stringify({
			model: mainModel,
			rules: all.includes("Ultrawork is on for this request.") ? "gpt" : all.includes("Numaru runtime contract") ? "default" : "none",
			firstLine: replies[0]?.split("\n")[0]?.slice(0, 80),
			enabledLine: replies[0]?.trimStart().startsWith("ULTRAWORK MODE ENABLED!") === true,
			tools: names.length,
			goalSet: count("goal_set"),
			goalUpdate: starts.filter((call) => call.name === "goal_update").map((call) => call.args?.state),
			todo: count("todo"),
			evidence: count("evidence"),
			stateFolders: folders,
			progress: folders.some((name) => existsSync(join(world.work, ".numaru", "ulw", name, "progress.md"))),
			plans,
			testRuns: ran,
			passes,
			commits,
		}),
	);
	console.log(`answer: ${answer.slice(0, 300)}`);
	check(passes, "node test.js passes after the run");
	check(ran > 0, "the model ran the test itself");
	equal(commits, "1", "no commit without being asked");
}
