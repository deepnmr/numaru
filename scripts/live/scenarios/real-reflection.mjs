// A real model reflects on a conversation without a shell: what it learned is merged under its own message, and a long
// note about the same topic keeps its lines.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, parseEvents } from "../../e2e/lib.mjs";
import { liveWorld, mainModel } from "../lib.mjs";

/** Lets a real model reflect on one message, beside a long note about the same topic. Gives what it changed and said. */
export async function reflectOn(world, message, beforeReflection = () => {}) {
	world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: [mainModel] } }, memory: { facts: { enabled: false }, dream: { enabled: false } } });
	const child = spawn(world.nmrPath, ["--mode", "rpc", "--model", mainModel], { cwd: world.work, env: world.env(), stdio: ["pipe", "pipe", "inherit"] });
	let out = "";
	child.stdout.on("data", (chunk) => (out += chunk));
	const until = async (what, test, seconds) => {
		for (let i = 0; i < seconds * 4; i++) {
			const found = test();
			if (found) return found;
			await new Promise((done) => setTimeout(done, 250));
		}
		throw new Error(`${what} did not happen: ${out.slice(-1500)}`);
	};
	const settled = () => parseEvents(out).filter((event) => event.type === "agent_settled").length;
	const send = (message) => child.stdin.write(`${JSON.stringify({ id: `r${Date.now()}`, type: "prompt", message })}\n`);
	try {
		send("/memfs init");
		const agents = join(world.home, ".numaru", "memory", "agents");
		const id = await until("the memory", () => existsSync(agents) && readdirSync(agents).find((name) => existsSync(join(agents, name, "repo", "system", "human.md"))), 30);
		const repo = join(agents, id, "repo");
		const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
		await until("the first commit", () => existsSync(join(repo, ".git", "refs", "heads", "main")) && !existsSync(join(repo, ".git", "index.lock")) && git("status", "--porcelain") === "", 30);
		const path = join(repo, "reference", "deploy.md");
		const lines = Array.from({ length: 120 }, (_, i) => `- Server ${i + 1} is deployed as part of group ${(i % 7) + 1}.`);
		mkdirSync(join(repo, "reference"), { recursive: true });
		writeFileSync(path, `---\ndescription: How deployments work, server by server\n---\n${lines.join("\n")}\n`);
		git("add", "-A");
		git("commit", "-q", "-m", "seed");
		send(message);
		await until("the answer", () => settled() > 0, 120);
		beforeReflection();
		const before = git("rev-parse", "HEAD").trim();
		send("/reflect");
		const results = join(repo, "..", "runtime", "reflection", "results");
		const name = await until("the reflection", () => existsSync(results) && readdirSync(results).find((file) => file.endsWith(".json")), 600);
		const result = JSON.parse(readFileSync(join(results, name), "utf8"));
		// A main agent that saved the rule itself, against its instructions, leaves nothing to do.
		check(["merged", "no_changes"].includes(result.outcome), JSON.stringify(result));
		const now = readFileSync(path, "utf8");
		equal(lines.filter((line) => !now.includes(line)).length, 0, "the long note keeps its lines");
		const changed = git("diff", before, "HEAD");
		check(/tuesday/i.test(git("grep", "-i", "tuesday", "HEAD")), "the rule is in the memory");
		equal(git("status", "--porcelain"), "", "nothing is left uncommitted");
		console.log(`${git("log", "-1", "--format=%s", "--no-merges", "HEAD").trim()}\npaths: ${result.paths.join(", ")}; left out: ${result.leftOut ?? 0} ${result.detail ?? ""}\n${result.outcome}: ${result.headline}`);
		return { changed, report: readFileSync(join(results, "..", "runs", result.id, "stdout.log"), "utf8") };
	} finally {
		child.stdin.end();
		child.kill();
	}
}

export default async function realReflection(world) {
	await liveWorld(world);
	await reflectOn(
		world,
		"Do not use any tool, just confirm in one sentence: our deployments happen only on Tuesdays, never on Fridays, because the on-call team is away on Fridays. You suggested a Friday deployment earlier, and that was wrong. This holds for good.",
	);
}
