#!/usr/bin/env node
// node scripts/checklist/run.mjs <id>... | --all | --area <letter> | --write-doc | --summary
// Exit 0 only when every item that ran is PASS (for --summary: when every item is PASS).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { areas, items } from "./items.mjs";
import { evidenceDir, readState, renderDoc, repoRoot, runItem, summarize, writeState } from "./lib.mjs";

const args = process.argv.slice(2);
const state = readState();

if (args.includes("--write-doc")) {
	writeFileSync(join(repoRoot, "docs", "CHECKLIST.md"), `${renderDoc(items, areas, state)}\n`);
	console.log(`docs/CHECKLIST.md written: ${JSON.stringify(summarize(items, state))}`);
	process.exit(0);
}
if (args.includes("--summary")) {
	const totals = summarize(items, state);
	console.log(JSON.stringify(totals));
	for (const item of items) if (state[item.id]?.state !== "PASS") console.log(`${item.id} ${state[item.id]?.state ?? "UNDECIDED"}`);
	process.exit(totals.pass === totals.total ? 0 : 1);
}

const areaIndex = args.indexOf("--area");
const wanted = args.includes("--all")
	? items
	: areaIndex >= 0
		? items.filter((item) => item.area === args[areaIndex + 1])
		: items.filter((item) => args.includes(item.id));
const unknown = args.filter((arg) => !arg.startsWith("--") && arg !== args[areaIndex + 1] && !items.some((item) => item.id === arg));
if (unknown.length > 0 || wanted.length === 0) {
	console.error(`unknown or missing item: ${unknown.join(", ") || "(none given)"}`);
	process.exit(2);
}

for (const item of wanted) {
	const result = await runItem(item);
	state[item.id] = { state: result.state, at: result.at, checks: result.checks };
	writeState(state);
	console.log(`${item.id} ${result.state} ${result.file}`);
}
const totals = summarize(wanted, state);
console.log(`ran ${wanted.length}, failed ${totals.fail}, NOT-VERIFIED ${totals.notVerified}, evidence in ${evidenceDir()}`);
process.exit(totals.pass === totals.total ? 0 : 1);
