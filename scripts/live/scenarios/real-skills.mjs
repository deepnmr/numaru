// A real model works by the skills as they are installed: a commit, a kept graph, AGENTS.md for a small project, and a
// plan by dispute with five helpers. NUMARU_LIVE_SKILLS picks parts: commit,graph,init,hyperplan. The last one is costly.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveWorld, mainModel } from "../lib.mjs";

const wanted = (process.env.NUMARU_LIVE_SKILLS ?? "commit,graph,init,hyperplan").split(",");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** One conversation over RPC that goes on until nothing has happened for a while. `then` is called after that and gives the next message, if any. */
export async function converse(world, message, { minutes, quietMs = 15_000, busy = () => false, then = () => undefined }) {
	const child = spawn(world.nmrPath, ["--mode", "rpc", "--model", mainModel], { cwd: world.work, env: world.env(), stdio: ["pipe", "pipe", "inherit"] });
	const events = [];
	let rest = "";
	let last;
	child.stdout.on("data", (chunk) => {
		last = Date.now();
		const lines = (rest + chunk).split("\n");
		rest = lines.pop();
		for (const line of lines.filter((item) => item.startsWith("{"))) {
			const event = JSON.parse(line);
			events.push(event);
			if (event.type !== "extension_ui_request" || !["confirm", "select", "input"].includes(event.method)) continue;
			console.log(`asked: ${event.title} ${event.message ?? ""} ${(event.options ?? []).join(" | ")}`.slice(0, 500));
			const reply = event.method === "confirm" ? { confirmed: true } : event.method === "select" ? { value: event.options[0] } : { cancelled: true };
			child.stdin.write(`${JSON.stringify({ type: "extension_ui_response", id: event.id, ...reply })}\n`);
		}
	});
	const end = Date.now() + minutes * 60_000;
	const settled = () => events.findLastIndex((event) => event.type === "agent_settled") > events.findLastIndex((event) => event.type === "agent_start");
	for (let next = message; next !== undefined; next = Date.now() < end ? then(events) : undefined) {
		const before = events.length;
		last = Date.now();
		child.stdin.write(`${JSON.stringify({ id: String(before + 1), type: "prompt", message: next })}\n`);
		while (Date.now() < end && !(events.length > before && settled() && Date.now() - last > quietMs && !busy(events))) await sleep(500);
	}
	const inTime = Date.now() < end;
	child.stdin.end();
	await new Promise((done) => child.once("close", done));
	const tools = events.filter((event) => event.type === "tool_execution_end").map((event) => ({ name: event.toolName, failed: event.isError, text: JSON.stringify(event.result) }));
	const starts = events.filter((event) => event.type === "tool_execution_start").map((event) => ({ name: event.toolName, args: event.args }));
	const answer = events.filter((event) => event.type === "message_end" && event.message?.role === "assistant").at(-1)?.message.content.map((part) => part.text ?? "").join("") ?? "";
	console.log(`--- ${message.slice(0, 60)}\ntools: ${tools.map((tool) => tool.name + (tool.failed ? "!" : "")).join(" ")}\nanswer: ${answer.slice(0, 1500)}`);
	for (const tool of tools.filter((item) => item.failed)) console.log(`failed ${tool.name}: ${tool.text.slice(0, 400)}`);
	check(inTime, "the work ended in time");
	return { tools, starts, answer, events };
}

export default async function realSkills(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const git = (...args) => execFileSync("git", args, { cwd: world.work, encoding: "utf8" });
	git("init", "-q", "-b", "trunk");
	git("config", "user.name", "Owner");
	git("config", "user.email", "owner@example.com");
	const put = (path, text) => {
		mkdirSync(join(world.work, path, ".."), { recursive: true });
		writeFileSync(join(world.work, path), text);
	};
	put("package.json", '{"name":"shop","type":"module","scripts":{"test":"node --test"}}\n');
	put("src/price.js", "// Prices are whole cents. NEVER use fractions here.\nexport function total(items) {\n\treturn items.reduce((sum, item) => sum + item.cents * item.count, 0);\n}\n");
	put("test/price.test.js", 'import test from "node:test";\nimport assert from "node:assert";\nimport { total } from "../src/price.js";\ntest("total", () => assert.equal(total([{ cents: 250, count: 2 }]), 500));\n');
	git("add", ".");
	git("commit", "-qm", "add price module");

	if (wanted.includes("commit")) {
		put("src/price.js", `${readFileSync(join(world.work, "src/price.js"), "utf8")}\nexport const format = (cents) => (cents / 100).toFixed(2);\n`);
		put("NOTES.md", "Opening hours: 9 to 5.\n");
		await converse(world, "/git Commit everything I changed, the notes too.", { minutes: 4 });
		const log = git("log", "--format=%an|%s|%b%x00").split("\0").slice(0, -2);
		console.log(log.join("\n"));
		check(git("status", "--porcelain").trim() === "" && log.length === 2, "two concerns became two commits");
		check(log.every((entry) => entry.includes("Made with [numaru]") && entry.trim().startsWith("Owner|")), "with the footer and the user's name");
	}

	if (wanted.includes("graph")) {
		const run = await converse(
			world,
			'Keep a workflow graph for me under the name "greet", for all my projects: node "write" (category quick) writes the word hello into greet-<key of the run>.txt, node "check" (category quick) reads that file and reports PASS or FAIL. Then run it once by its name.',
			{ minutes: 6, busy: () => !readdirSync(world.work).some((name) => /^greet-.*\.txt$/.test(name)) },
		);
		const saved = JSON.parse(readFileSync(join(world.home, ".numaru", "dags", "greet.json"), "utf8"));
		check(JSON.stringify(saved).includes("{{key}}"), "the kept graph has a mark for the key");
		check(run.starts.some((call) => call.name === "workflow" && call.args.action === "start" && call.args.saved === "greet"), "it was started by its name");
	}

	if (wanted.includes("init")) {
		const run = await converse(world, "/init-deep Keep the files on this computer only.", { minutes: 8 });
		const text = readFileSync(join(world.work, "AGENTS.md"), "utf8");
		console.log(text);
		check(/cent/i.test(text) && text.includes("test"), "the rule about cents and the test command are in it");
		check(run.starts.some((call) => call.name === "bash" && String(call.args.command).includes("measure.mjs")), "the repository was measured with the script");
		const record = JSON.parse(readFileSync(join(world.work, ".numaru", "init-deep.json"), "utf8"));
		check(record.mode === "local" && !git("status", "--porcelain").includes("AGENTS.md"), "recorded, and kept out of git");
		check(!existsSync(join(world.work, ".numaru", "init-deep")), "nothing is left over");
	}

	if (wanted.includes("hyperplan")) {
		const over = (events) => !events.some((event) => event.type === "tool_execution_end" && event.toolName === "team_delete");
		const run = await converse(world, "/hyperplan Plan how to add discount codes to this shop. Codes are kept in a JSON file; no server.", { minutes: 25, quietMs: 20_000, busy: over });
		const team = run.starts.find((call) => call.name === "team_create");
		const spec = typeof team?.args.inline_spec === "string" ? JSON.parse(team.args.inline_spec) : team?.args.inline_spec;
		check(spec?.members.length === 5, "five members");
		const reached = [1, 2, 3].map((round) => {
			const receivers = run.starts.filter((call) => call.name === "task_send" && JSON.stringify(call.args).includes(`ROUND ${round}`)).map((call) => call.args.to);
			return receivers.includes("*") ? 5 : new Set(receivers).size;
		});
		console.log(`members reached per round: ${reached.join(", ")}`);
		check(reached[0] === 5 && reached[1] === 5 && reached[2] >= 4, "all three rounds were held");
		check(run.starts.some((call) => call.name === "task" && call.args.tasks.some((task) => task.agent === "plan" || task.skills?.includes("ulw-plan"))), "a separate planner wrote the plan");
		check(run.starts.at(-1)?.name !== "team_create" && run.tools.some((tool) => tool.name === "team_delete" && !tool.failed), "the team was cleared away");
	}
}
