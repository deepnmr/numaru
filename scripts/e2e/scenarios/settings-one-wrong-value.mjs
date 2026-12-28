import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function settingsOneWrongValue(world) {
	world.script([
		{ match: "^break it$", toolCalls: [{ name: "bash", arguments: { command: "cp broken.json \"$SETTINGS\"" } }] },
		{ onTool: "^bash$", toolCalls: [{ name: "todo", arguments: { op: "view" } }] },
		{ onTool: "^todo$", text: "todo answered: $RESULT" },
	]);
	const file = join(world.agentDir(), "layer-data", "numaru", "settings.json");

	world.settings({ todo: { maxNudges: 99 }, disabled: ["web", "todos"], nonsense: true });
	const start = await world.ask("hello");
	equal(start.code, 0, start.stderr);
	const offered = world.offeredTools();
	check(offered.includes("todo") && offered.includes("task"), `numaru is there: ${offered}`);
	check(!offered.includes("web_fetch"), "what the file turns off stays off");
	for (const part of ["todo.maxNudges: above maximum", "nonsense: unknown key", '"todos" is not a feature'])
		check(start.stderr.includes(part), `${part} is told: ${start.stderr}`);
	equal(start.stderr.split("todo.maxNudges").length, 2, "told once");

	world.settings({ disabled: ["web"] });
	writeFileSync(join(world.work, "broken.json"), JSON.stringify({ todo: { maxNudges: 99 } }));
	const during = await world.ask("break it", { env: { SETTINGS: file }, args: ["--yolo", "--"] });
	equal(during.code, 0, during.stderr);
	check(during.answer.startsWith("todo answered") && !during.answer.includes("LAYER_SETTINGS_INVALID"), during.answer);
	check(!during.stderr.includes("LAYER_SETTINGS_INVALID"), during.stderr);

	writeFileSync(file, "{ not json", { mode: 0o600 });
	const unreadable = await world.ask("hello");
	check(world.offeredTools().includes("todo"), "numaru starts on its defaults");
	check(unreadable.stderr.includes("is not valid JSON"), unreadable.stderr);
}
