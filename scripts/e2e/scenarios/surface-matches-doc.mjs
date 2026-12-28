import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, repoRoot } from "../lib.mjs";

/** Names in the first column of the table under a heading of docs/SURFACE.md. */
function documented(doc, heading) {
	const start = doc.indexOf(heading);
	check(start >= 0, `docs/SURFACE.md has the section ${heading}`);
	const end = doc.indexOf("\n## ", start + heading.length);
	const names = [];
	for (const match of doc.slice(start, end < 0 ? undefined : end).matchAll(/^\| `\/?([^`]+)`( \*)? \|/gm)) names.push({ name: match[1], deferred: match[2] !== undefined });
	return names;
}

export default async function surfaceMatchesDoc(world) {
	const doc = readFileSync(join(repoRoot, "docs", "SURFACE.md"), "utf8");
	const generated = await exec("node", ["scripts/gen-docs.mjs", "--print-surface"], { cwd: repoRoot, env: world.env() });
	check(generated.code === 0, `gen-docs failed: ${generated.stderr.slice(-300)}`);
	equal(doc.trim(), generated.stdout.trim(), "docs/SURFACE.md equals the generated text");

	// The engine without numaru offers its built-in tools; with numaru it offers those plus exactly the documented ones.
	const bare = await exec(process.env.NUMARU_ENGINE_BIN, ["--layer", join(repoRoot, "scripts", "e2e", "layers", "script-model"), "--trust-layer", "--print", "--mode", "json", "--model", "script/main", "hello"], { cwd: world.work, env: world.env() });
	check(bare.code === 0, `engine-only run exit ${bare.code}: ${bare.stderr.slice(-300)}`);
	const builtIn = world.offeredTools();
	const run = await world.ask("hello");
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-300)}`);
	const added = world.offeredTools().filter((tool) => !builtIn.includes(tool)).sort();
	const tools = documented(doc, "## 모델이 쓰는 도구");
	const named = (deferred) => tools.filter((tool) => tool.deferred === deferred).map(({ name }) => name);
	// The engine's own search tool is switched on by the deferred ones.
	equal(added, [...named(false), "tool_search"].sort(), "tools numaru adds on the real engine");
	check(named(true).length > 0, "some tools are only loaded when they are looked for");
	world.script([{ match: "^find", toolCalls: [{ name: "tool_search", arguments: { query: named(true).join(" "), limit: 100 } }] }]);
	await world.ask("find them");
	equal(world.offeredTools().filter((tool) => !builtIn.includes(tool)).sort(), [...tools.map(({ name }) => name), "tool_search"].sort(), "and the search finds every one of them");
}
