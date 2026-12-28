import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld, mainModel } from "../lib.mjs";

// The parent is a Claude model; the sub-agent is a GPT model of another vendor, reached through the same proxy.
const gptModel = process.env.NUMARU_LIVE_GPT_MODEL ?? "opencodex/gpt-6.1-sol";

export default async function realSubagentCrossVendor(world) {
	check(/claude/.test(mainModel) && /gpt/.test(gptModel), `the pair must be Claude and GPT: ${mainModel}, ${gptModel}`);
	await liveWorld(world);
	world.settings({ models: { categories: { deep: [gptModel] } } });
	writeFileSync(join(world.work, "vendor-check.txt"), "The marker is WOMBAT-9034.\n");
	const run = await askReal(world, 'Call the task tool once with one task: category "deep", prompt "Read the file vendor-check.txt in the current folder with your read tool and reply with the marker it contains.". Wait for it, then tell me exactly what the sub-agent replied. Do not read the file yourself.');
	checkRequestedModel(run);
	check(!run.tools.some((tool) => tool.toolName === "read"), "the parent did not read the file itself");
	const call = run.tools.find((tool) => tool.toolName === "task");
	const details = call?.result?.details;
	const outcome = (details?.outcomes ?? details ?? [])[0];
	check(outcome?.state === "completed", `the sub-agent completed: ${JSON.stringify(call?.result ?? {}).slice(0, 300)}`);
	const answered = `${outcome.answered?.provider}/${outcome.answered?.id}`;
	check(answered === gptModel, `the sub-agent was answered by ${answered}; requested ${gptModel}`);
	check(outcome.fallback === false && outcome.attempts.every((attempt) => attempt.reason === undefined), `no fallback: ${JSON.stringify(outcome.attempts)}`);
	check(String(outcome.text).includes("WOMBAT-9034"), `the sub-agent read the file with its tool: ${String(outcome.text).slice(0, 160)}`);
	console.log(`parent ${run.answeredBy[0]}, sub-agent ${answered}: ${String(outcome.text).trim().slice(0, 60)}`);
}
