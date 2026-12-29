// With the usual rules for private files a read-only helper can list and search the project, and the private files stay
// out of what it sees.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installPreset } from "../../../src/guard/preset.ts";
import { check, equal } from "../lib.mjs";

export default async function helpersSearchUnderRules(world) {
	await world.link();
	installPreset({ agentDir: world.agentDir() });
	mkdirSync(join(world.work, "src"), { recursive: true });
	writeFileSync(join(world.work, "src", "open.txt"), "marker in the open\n");
	writeFileSync(join(world.work, ".env"), "marker PRIVATE-ONE\n");
	writeFileSync(join(world.work, "src", "server.key"), "marker PRIVATE-TWO\n");
	world.script([
		{
			match: "^look around$",
			toolCalls: [
				{ name: "ls", arguments: { path: world.work } },
				{ name: "find", arguments: { pattern: "*", path: world.work } },
				{ name: "grep", arguments: { pattern: "marker", path: world.work } },
				{ name: "grep", arguments: { pattern: "marker", path: join(world.work, ".env") } },
			],
		},
		{ match: "^parent$", toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "look around", agent: "explore" }] } }] },
		{ onTool: "^task$", text: "done" },
	]);
	// A helper gets no tool that the session has switched off, and these three are off by default.
	const run = await world.ask("parent", { args: ["--tools", "read,bash,grep,find,ls,task"] });
	equal(run.code, 0, run.stderr);
	const results = world.modelLog().flatMap((row) => row.toolResults ?? []);
	const of = (name) => results.filter(({ toolName }) => toolName === name).map(({ text }) => text);
	check(of("ls")[0]?.includes("src/"), `the folder is listed: ${of("ls")[0]}`);
	check(of("find")[0]?.includes("open.txt"), `files are found: ${of("find")[0]}`);
	check(of("grep")[0]?.includes("marker in the open"), `text is found: ${of("grep")[0]}`);
	check(of("grep")[1]?.includes("denied"), `the private file itself is refused: ${of("grep")[1]}`);
	const seen = JSON.stringify([...of("ls"), ...of("find"), ...of("grep")]);
	check(!/PRIVATE-|server\.key/.test(seen), `private files stay out: ${seen.slice(0, 600)}`);
}
