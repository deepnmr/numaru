// A real model finds out by itself how to start another session, give it work and read the result.
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld } from "../lib.mjs";

export default async function realThread(world) {
	await liveWorld(world);
	world.extraEnv.NUMARU_THREAD_IDLE_MS = "60000";
	const run = await askReal(
		world,
		"Open another session called helper that runs beside this one. Ask it to answer with the word QUOKKA followed by the product of 17 and 23. Wait until it is done, then read what it said and repeat it to me.",
	);
	checkRequestedModel(run);
	check(run.tools[0]?.toolName === "tool_search", `it looked for the tools first: ${run.tools.map((tool) => tool.toolName).join(",")}`);
	const used = run.tools.filter((tool) => tool.toolName.startsWith("thread_"));
	const ops = used.map((tool) => JSON.parse(tool.result.content[0].text));
	check(ops.some((result) => result.kind === "ok" && (result.delivery ?? result.prompt?.delivery)?.kind === "started"), `the message started the other session: ${JSON.stringify(ops).slice(0, 1500)}`);
	check(ops.some((result) => result.items?.some(({ role, content }) => role === "assistant" && content.includes("391"))), `the answer was read: ${JSON.stringify(ops).slice(0, 1500)}`);
	check(run.text.includes("391"), `and repeated: ${run.text.slice(0, 300)}`);
	check(ops.some((result) => result.wait?.outcome === "settled"), `it waited by reading: ${JSON.stringify(ops).slice(0, 1500)}`);
	console.log(`thread calls: ${used.length}, refused: ${ops.filter((result) => result.kind === "error").length}; answered by ${run.answeredBy[0]}`);
}
