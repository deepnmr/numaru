import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, childModel, liveWorld } from "../lib.mjs";

export default async function realSubagent(world) {
	await liveWorld(world);
	world.settings({ models: { categories: { quick: [childModel] } } });
	const run = await askReal(world, 'Call the task tool once with one task: category "quick", prompt "Reply with exactly: PINEAPPLE-4242". Wait for it, then tell me exactly what the sub-agent replied.');
	checkRequestedModel(run);
	const calls = run.tools.filter((tool) => tool.toolName === "task");
	check(calls.length >= 1, `the model called task: ${run.tools.map((tool) => tool.toolName).join(",")}`);
	const outcomes = calls.flatMap((call) => call.result?.details?.outcomes ?? call.result?.details ?? []);
	const outcome = Array.isArray(outcomes) ? outcomes[0] : undefined;
	check(outcome !== undefined, `the task result carries an outcome: ${JSON.stringify(calls[0]?.result ?? {}).slice(0, 400)}`);
	const answered = `${outcome.answered?.provider}/${outcome.answered?.id}`;
	check(outcome.state === "completed", `child state ${outcome.state}: ${outcome.error}`);
	check(answered === childModel, `the child was answered by ${answered}; requested ${childModel}`);
	check(outcome.fallback === false && outcome.attempts.every((attempt) => attempt.reason === undefined), `no fallback in the child: ${JSON.stringify(outcome.attempts)}`);
	check(String(outcome.text).includes("PINEAPPLE-4242"), `child text: ${String(outcome.text).slice(0, 120)}`);
	check(run.text.includes("PINEAPPLE-4242"), `the parent reports the child's reply: ${run.text.slice(0, 200)}`);
	console.log(`parent ${run.answeredBy[0]}, child ${answered}: ${String(outcome.text).trim().slice(0, 40)}`);
}
