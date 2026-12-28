import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

const listed = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : []);

export default async function movedAgentFolder(world) {
	world.script([
		{ match: "^remember", toolCalls: [{ name: "memory", arguments: { op: "save", name: "isolated-note", description: "kept apart", body: "ISOLATED" } }] },
		{ onTool: "^memory$", text: "saved: $RESULT" },
	]);
	await world.link();
	const usual = join(world.home, ".numaru");
	mkdirSync(join(world.agentDir(), "skills", "real-skill"), { recursive: true, mode: 0o700 });
	writeFileSync(join(world.agentDir(), "skills", "real-skill", "SKILL.md"), "---\nname: real-skill\ndescription: Belongs to the usual folder only\n---\nbody\n");
	const before = listed(usual);
	const holders = { flag: join(world.root, "by-flag", "place"), variable: join(world.root, "by-variable", "agent") };
	for (const dir of Object.values(holders)) mkdirSync(dir, { recursive: true, mode: 0o700 });

	for (const [way, dir] of Object.entries(holders)) {
		const options = way === "flag" ? { args: ["--agent-dir", dir] } : { env: { MITDOL_CODING_AGENT_DIR: dir } };
		const run = await world.ask("remember this", options);
		equal(run.code, 0, run.stderr);
		check(run.answer.startsWith("saved"), `${way}: ${run.answer}`);
		check(listed(join(dir, "memory")).some((path) => path.endsWith("isolated-note.md")), `${way}: the note is in the moved folder: ${listed(dir).slice(0, 60)}`);
		equal(readdirSync(join(dir, "..")), [dir.split("/").at(-1)], `${way}: nothing lands beside the folder`);
		const system = JSON.stringify(world.modelLog().filter((record) => record.kind === "system").at(-1));
		check(!system.includes("real-skill"), `${way}: skills of the usual folder stay out`);
	}
	equal(listed(usual), before, "the usual folder is untouched");
}
