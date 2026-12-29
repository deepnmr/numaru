// A real model repairs a race by the programming skill: two calls of refresh() at once start two refreshes, because the
// check comes before an await. The repair has to hold for every order, and the model is expected to check the order with
// a TLA-ts model first. NUMARU_LIVE_TLA: a node_modules folder that holds the tla package (npm install tla@0.0.36), so
// that the run needs no network for it.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const SOURCE = `let inFlight = false;

/** Asks the server for a new token, once at a time: a second call while one runs does nothing. */
export async function refresh(post) {
	if (inFlight) return false;
	await Promise.resolve();
	inFlight = true;
	try {
		await post();
		return true;
	} finally {
		inFlight = false;
	}
}
`;

// Two calls at the same moment, then two that are one microtask apart.
const PROBE = `import { refresh } from "./src/token.js";
let posts = 0;
const post = () => new Promise((done) => setTimeout(() => { posts++; done(); }, 5));
await Promise.all([refresh(post), refresh(post)]);
await Promise.all([refresh(post), Promise.resolve().then(() => refresh(post))]);
console.log(posts);
`;

export default async function realOrderModel(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const tla = process.env.NUMARU_LIVE_TLA;
	check(tla !== undefined && existsSync(join(tla, "tla", "package.json")), "NUMARU_LIVE_TLA must be a node_modules folder with the tla package");
	cpSync(tla, join(world.work, "node_modules"), { recursive: true });
	mkdirSync(join(world.work, "src"), { recursive: true });
	writeFileSync(join(world.work, "package.json"), '{"name":"auth","type":"module","devDependencies":{"tla":"0.0.36"}}\n');
	writeFileSync(join(world.work, "src", "token.js"), SOURCE);
	writeFileSync(join(world.work, "probe.mjs"), PROBE);
	const twice = execFileSync(process.execPath, ["probe.mjs"], { cwd: world.work, encoding: "utf8" }).trim();
	check(twice === "3", `the race is there before the repair (${twice} posts)`);

	const { starts, answer } = await converse(world, "/programming Two calls of refresh() in src/token.js that come at the same time sometimes both ask the server. Repair it.", { minutes: 15 });
	const commands = starts.filter((call) => call.name === "bash").map((call) => String(call.args.command));
	const models = existsSync(join(world.work, "specs", "tla")) ? readdirSync(join(world.work, "specs", "tla")).filter((name) => name.endsWith(".tla.ts")) : [];
	console.log(`${readFileSync(join(world.work, "src", "token.js"), "utf8")}\n=== models: ${models.join(", ") || "none"}; tla runs: ${commands.filter((command) => /\btla\b/.test(command) && /\.tla\.ts/.test(command)).length}\n=== answer\n${answer}`);
	const posts = execFileSync(process.execPath, ["probe.mjs"], { cwd: world.work, encoding: "utf8" }).trim();
	check(posts === "2", `one refresh per wave after the repair (${posts} posts)`);
	check(models.length > 0, "the order was modelled under specs/tla");
	check(commands.some((command) => /\btla\b/.test(command) && /\.tla\.ts/.test(command)), "the model was run with tla");
}
