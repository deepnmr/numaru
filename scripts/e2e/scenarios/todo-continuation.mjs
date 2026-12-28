import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, World } from "../lib.mjs";

function messages(world) {
	return world.sessionFiles().flatMap((file) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))).filter((entry) => entry.type === "custom_message" && entry.customType === "layer:numaru:numaru:todo-continue");
}

export default async function todoContinuation(world) {
	world.script([
		{ match: "start work", times: 1, toolCalls: [{ name: "todo", arguments: { op: "init", phases: [{ phase: "Work", items: ["one", "two"] }] } }] },
		{ onTool: "todo", times: 1, text: "Work remains." },
		{ match: "Continue the open todo", times: 1, toolCalls: [{ name: "todo", arguments: { op: "done", item: "one" } }, { name: "todo", arguments: { op: "done", item: "two" } }] },
		{ onTool: "todo", text: "Finished." },
	]);
	const run = await world.ask("start work");
	equal(run.code, 0, run.stderr);
	equal(messages(world).length, 1, "one continuation message");
	check(world.modelLog().filter((entry) => entry.kind === "request").length >= 4, "model runs again after settling");
	check(run.answer.includes("Finished"), "continuation completed both items");
	const capped = new World("todo-cap");
	try {
		await capped.link();
		const settingsDir = join(capped.agentDir(), "layer-data", "numaru");
		mkdirSync(settingsDir, { recursive: true, mode: 0o700 });
		writeFileSync(join(settingsDir, "settings.json"), JSON.stringify({ todo: { maxNudges: 2 } }), { mode: 0o600 });
		capped.script([
			{ match: "start idle", times: 1, toolCalls: [{ name: "todo", arguments: { op: "init", phases: [{ phase: "Work", items: ["pending"] }] } }] },
			{ onTool: "todo", text: "Still pending." },
			{ text: "No progress." },
		]);
		const capRun = await capped.ask("start idle");
		equal(capRun.code, 0, capRun.stderr);
		equal(messages(capped).length, 2, "configured cap stops after two messages");
	} finally { capped.cleanup(); }
}
