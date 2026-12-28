import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function mainFallbackNotice(world) {
	mkdirSync(world.agentDir(), { recursive: true });
	writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ fallbackModels: [{ provider: "script", id: "second" }] }));
	world.script([{ model: "main", error: { status: 503, message: "503 Service unavailable" }, times: 20 }, { model: "second", text: "second answered" }]);
	const run = await world.ask("fallback please", { timeoutMs: 90000 });
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-400)}`);
	equal(run.answer, "second answered", "fallback answer");
	const events = run.events.filter((event) => event.type === "model_fallback");
	equal(events.length, 1, "one fallback event");
	const entries = world.sessionFiles().flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
	const notices = entries.filter((entry) => entry.customType === "layer:numaru:numaru:model-fallback");
	equal(notices.length, 1, "one numaru session notice");
	equal(notices[0].data, { from: { provider: "script", id: "main" }, to: { provider: "script", id: "second" }, reason: "server_error" }, "fallback notice data");
}
