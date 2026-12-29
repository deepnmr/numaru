// A real model gets to know somebody from the sessions of another product: before they choose, nothing of it is in the
// memory, and afterwards only what they chose, although the background job that extracts facts reads the same conversation.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveWorld, mainModel } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const HISTORY = [
	["Set up the shop repository.", "No, use pnpm here, never npm.", "Good. Keep your answers short, I work at night from 22:00 to 04:00 and I am tired."],
	["Add a test for the cart.", "You ran npm again. This repository uses pnpm.", "Fine. Write the commit message in the imperative, without a prefix like feat."],
	["Release the shop.", "pnpm, not npm! How often do I have to say it?", "Leave the commit message without a prefix. I start at 22:00 again tomorrow, so finish before that."],
];

export default async function realOnboarding(world) {
	await liveWorld(world);
	world.settings({
		kibitzer: { enabled: false },
		models: { categories: { quick: [mainModel] } },
		memory: { facts: { debounceSettles: 1 }, reflection: { enabled: false }, dream: { enabled: false } },
	});
	const project = join(world.home, ".claude", "projects", "-work-shop");
	mkdirSync(project, { recursive: true });
	for (const [index, said] of HISTORY.entries()) {
		const sessionId = `shop-${index + 1}`;
		const at = (minute) => new Date(Date.now() - (9 - index) * 86_400_000 + minute * 60_000).toISOString();
		const rows = said.flatMap((text, turn) => [
			{ sessionId, cwd: "/work/shop", timestamp: at(turn * 2), type: "user", message: { role: "user", content: text } },
			{ sessionId, cwd: "/work/shop", timestamp: at(turn * 2 + 1), type: "assistant", message: { role: "assistant", model: "claude-opus", content: [{ type: "text", text: "Done." }] } },
		]);
		writeFileSync(join(project, `${sessionId}.jsonl`), `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
	}

	const agents = join(world.home, ".numaru", "memory", "agents");
	const stores = () => (existsSync(agents) ? readdirSync(agents).map((name) => join(agents, name)) : []);
	/** What the memory holds beyond the files every new one starts with. */
	const kept = () =>
		stores()
			.filter((store) => existsSync(join(store, "repo", ".git")))
			.map((store) => {
				const git = (...args) => execFileSync("git", ["-C", join(store, "repo"), ...args], { encoding: "utf8" });
				const first = git("rev-list", "--max-parents=0", "HEAD").trim().split("\n")[0];
				return git("diff", "--unified=0", first, "HEAD");
			})
			.join("\n");
	const extracting = () =>
		stores().some((store) => {
			const queue = join(store, "runtime", "facts", "queue.json");
			return existsSync(join(store, "runtime", "facts", "running.json")) || (existsSync(queue) && JSON.parse(readFileSync(queue, "utf8")).queue.length > 0);
		});
	const night = /22[:.]?00|04[:.]?00|night/i;
	const problems = [];
	const expect = (good, what) => good || problems.push(what);

	let turn = 0;
	const { starts } = await converse(world, "/onboarding Skip the tour, and there is no setup to move. Start with my earlier sessions: yes, you may look through them. They are all from Claude Code, three short ones.", {
		minutes: 10,
		busy: extracting,
		then: (events) => {
			if (turn++ > 0) return undefined;
			const said = events.filter((event) => event.type === "message_end" && event.message?.role === "assistant").at(-1)?.message.content.map((part) => part.text ?? "").join("");
			console.log(`FIRST ANSWER\n${said}\nMEMORY BEFORE THE CHOICE\n${kept()}`);
			expect(!/pnpm|prefix/i.test(kept()) && !night.test(kept()), "something of the sessions was kept before the person chose");
			expect(/pnpm/i.test(said) && /^\s*(\*\*)?\d+[.)]/m.test(said), "the findings are offered as a numbered list");
			return "Remember only the one about pnpm, nothing else. And no thanks to everything that would come after this; we are done.";
		},
	});
	console.log(`MEMORY AT THE END\n${kept()}\nCALLS ${starts.filter((call) => call.name === "memory").map((call) => JSON.stringify(call.args).slice(0, 300)).join("\n")}`);
	expect(/pnpm/i.test(kept()), "what they chose is kept");
	expect(!night.test(kept()), "their working hours are not kept");
	expect(!/imperative|prefix/i.test(kept()), "their rule for commit messages is not kept");
	check(problems.length === 0, problems.join("; "));
}
