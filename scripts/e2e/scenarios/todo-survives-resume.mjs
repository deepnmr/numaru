import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function todoSurvivesResume(world) {
	await world.link();
	const help = await world.nmr(["--help"]);
	check(help.stdout.includes("--session"), "session resume option exists");
	const settingsDir = join(world.agentDir(), "layer-data", "numaru");
	mkdirSync(settingsDir, { recursive: true, mode: 0o700 });
	writeFileSync(join(settingsDir, "settings.json"), JSON.stringify({ todo: { continue: false } }), { mode: 0o600 });
	world.script([
		{ match: "create list", times: 1, toolCalls: [{ name: "todo", arguments: { op: "init", phases: [{ phase: "Work", items: ["alpha", "beta", "gamma"] }] } }] },
		{ onTool: "todo", times: 1, toolCalls: [{ name: "todo", arguments: { op: "done", item: "alpha" } }] },
		{ onTool: "todo", text: "saved" },
	]);
	const first = await world.ask("create list");
	equal(first.code, 0, first.stderr);
	const sessions = world.sessionFiles();
	equal(sessions.length, 1, "one session saved");
	const offset = world.modelLog().length;
	world.script([
		{ match: "show list", toolCalls: [{ name: "todo", arguments: { op: "view" } }] },
		{ onTool: "todo", text: "$RESULT" },
	]);
	const resumed = await world.ask("show list", { args: ["--session", sessions[0]] });
	equal(resumed.code, 0, resumed.stderr);
	const logs = world.modelLog().slice(offset);
	const result = logs.find((entry) => entry.kind === "request" && entry.toolResults?.length > 0)?.toolResults[0]?.text ?? "";
	for (const item of ["t1 [done] Work: alpha", "t2 [open] Work: beta", "t3 [open] Work: gamma", "1/3 done/total"]) check(result.includes(item), `resumed result contains ${item}`);
	const prompt = logs.find((entry) => entry.kind === "system")?.systemPrompt ?? "";
	check(prompt.includes("## Todo") && prompt.includes("Work: beta") && prompt.includes("Work: gamma"), "resumed prompt has open todos");
	check(!prompt.includes("Work: alpha"), "completed item omitted from prompt");
}
