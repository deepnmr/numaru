// The main session goes on to the next model when the provider does not serve the one asked for, without asking it twice.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
export default async function (world) {
	mkdirSync(world.agentDir(), { recursive: true });
	writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ fallbackModels: [{ provider: "script", id: "second" }] }));
	world.script([{ model: "main", error: { status: 404, message: '404: {"message":"The requested model is not available from the provider."}' } }, { model: "second", text: "second answered" }]);
	const run = await world.ask("hello");
	equal([run.code, run.answer], [0, "second answered"], "the next model answers");
	equal(run.events.filter((e) => e.type === "model_fallback").map((e) => e.reason), ["model_not_found"], "the reason");
	check(world.modelLog().filter((r) => r.kind === "request").length === 2, "no retry of the missing model");
}
