// Helpers for the scenarios that talk to a real model through a running opencodex proxy.
// NUMARU_LIVE_OPENCODEX_HOME: the proxy's own config folder (the scenario HOME is a temp folder, so the proxy client needs it).
// NUMARU_LIVE_MODEL / NUMARU_LIVE_CHILD_MODEL: "provider/model id" to ask; defaults below.
import { existsSync } from "node:fs";
import { check, parseEvents } from "../e2e/lib.mjs";
import { install } from "../e2e/admin-world.mjs";

export const mainModel = process.env.NUMARU_LIVE_MODEL ?? "opencodex/anthropic/claude-haiku-5-5";
export const childModel = process.env.NUMARU_LIVE_CHILD_MODEL ?? "opencodex/anthropic/claude-haiku-4-5";

/** Installs the bundle into the world's HOME and fills the model list from the real proxy. */
export async function liveWorld(world) {
	const proxyHome = process.env.NUMARU_LIVE_OPENCODEX_HOME ?? "";
	check(proxyHome !== "" && existsSync(proxyHome), "NUMARU_LIVE_OPENCODEX_HOME must be the config folder of the running opencodex proxy");
	world.extraEnv.OPENCODEX_HOME = proxyHome;
	await install(world);
	const sync = await world.nmr(["models", "sync"]);
	check(sync.code === 0, `models sync exit ${sync.code}: ${sync.stdout}${sync.stderr}`);
	return world;
}

/** One real conversation in print mode. Returns the events plus what the checks need. */
export async function askReal(world, prompt, { model = mainModel, timeoutMs = 240_000 } = {}) {
	const [provider, ...rest] = model.split("/");
	const result = await world.nmr(["--print", "--mode", "json", "--provider", provider, "--model", rest.join("/"), prompt], { timeoutMs });
	const events = parseEvents(result.stdout);
	const answers = events.filter((event) => event.type === "message_end" && event.message?.role === "assistant").map((event) => event.message);
	const text = (answers.at(-1)?.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("");
	return {
		...result,
		events,
		text,
		answeredBy: [...new Set(answers.map((message) => `${message.provider}/${message.model}`))],
		fallbacks: events.filter((event) => event.type === "model_fallback"),
		tools: events.filter((event) => event.type === "tool_execution_end"),
	};
}

/** The requested model answered every assistant message itself and nothing fell back. */
export function checkRequestedModel(run, model = mainModel) {
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-400)}`);
	check(run.answeredBy.length === 1 && run.answeredBy[0] === model, `answered by ${run.answeredBy.join(", ")}; requested ${model}`);
	check(run.fallbacks.length === 0, `${run.fallbacks.length} fallback record(s)`);
}
