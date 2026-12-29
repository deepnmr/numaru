// Helpers for the scenarios that talk to a real model through a running opencodex proxy.
// NUMARU_LIVE_OPENCODEX_HOME: the proxy's own config folder (the scenario HOME is a temp folder, so the proxy client needs it).
// NUMARU_LIVE_MODEL / NUMARU_LIVE_CHILD_MODEL: "provider/model id" to ask; defaults below.
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configure } from "../e2e/browser-support.mjs";
import { check, parseEvents, repoRoot } from "../e2e/lib.mjs";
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

/** Gives the installed copy the browser of NUMARU_BROWSER_DIR, for the browser tool and for the scripts of skills. */
export function liveBrowser(world, settings = {}) {
	configure(world);
	const { browser } = JSON.parse(readFileSync(join(world.agentDir(), "layer-data", "numaru", "settings.json"), "utf8"));
	const folder = join(world.home, ".numaru", "browser");
	mkdirSync(join(folder, "node_modules"), { recursive: true });
	writeFileSync(join(folder, "package.json"), "{}");
	symlinkSync(realpathSync(join(repoRoot, "node_modules", "playwright-core")), join(folder, "node_modules", "playwright-core"));
	world.extraEnv.NUMARU_BROWSER = browser.executablePath;
	world.settings({ browser, ...settings });
	return browser.executablePath;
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
