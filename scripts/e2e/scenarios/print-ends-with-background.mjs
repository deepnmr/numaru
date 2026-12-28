import { check, equal } from "../lib.mjs";

export default async function printEndsWithBackground(world) {
	const helper = (name) => ({ prompt: `slow child ${name}`, name });
	const keepsWorking = { toolCalls: [{ name: "todo", arguments: { op: "view" } }] };
	world.script([
		{
			match: "^parent$",
			toolCalls: [{ name: "task", arguments: { tasks: ["a", "b", "c", "d", "e", "f"].map(helper), background: true } }],
		},
		{ onTool: "^task$", text: "started: $RESULT" },
		{ match: "^slow child", toolCalls: [{ name: "bash", arguments: { command: "sleep 6; echo helper-finished" } }] },
		{ onTool: "^bash$", text: "child says $RESULT" },
		{ match: "cancelled", ...keepsWorking },
		{ onTool: "^todo$", times: 200, ...keepsWorking },
	]);
	const started = Date.now();
	const run = await world.ask("parent", { args: ["--yolo", "--"], timeoutMs: 30_000 });
	const requests = world.modelLog().filter((record) => record.kind === "request");
	const turns = requests.length - requests.filter((record) => /^slow child/.test(record.lastText)).length;
	const detail = `${Date.now() - started} ms, code ${run.code}, ${turns} requests of the session\n${run.stderr.slice(0, 1000)}`;
	equal(run.code, 0, `the run did not end by itself: ${detail}`);
	equal(turns, 2, `a turn started after the answer: ${detail}`);
	check(!run.stderr.includes("could not resolve the persisted"), detail);
	check(run.stderr.includes("6 background helpers were stopped"), detail);
	check(run.answer.includes("without background"), run.answer);
}
