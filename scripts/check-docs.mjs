#!/usr/bin/env node
// node scripts/check-docs.mjs [--notice | --config | --architecture | --browser-attach]
// Without a flag: the document set is complete, the feature verdicts add up and cite real checklist items, no gap is open.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { items } from "./checklist/items.mjs";
import { finish, repoRoot, run } from "./lib/run.mjs";

const read = (path) => (existsSync(join(repoRoot, path)) ? readFileSync(join(repoRoot, path), "utf8") : undefined);
const problems = [];
const flag = process.argv[2];

if (flag === "--notice") {
	const notice = read("NOTICE");
	if (notice === undefined) problems.push("NOTICE is missing");
	else for (const needed of ["mitdol", "pi", "omo", "kbsi", "playwright-core", "Apache-2.0", "MIT"]) if (!notice.includes(needed)) problems.push(`NOTICE does not mention ${needed}`);
	if (read("LICENSE") === undefined) problems.push("LICENSE is missing");
	const packed = run("node", ["scripts/check-pack.mjs", "--has", "LICENSE", "--has", "NOTICE"]);
	if (packed.code !== 0) problems.push(`the bundle check failed: ${packed.output.slice(-400)}`);
	finish("check-docs --notice", problems);
}

if (flag === "--config") {
	const generated = run("node", ["scripts/gen-docs.mjs", "--print-config"]);
	if (generated.code !== 0) problems.push(`could not generate the settings table: ${generated.output.slice(-400)}`);
	else if ((read("docs/CONFIG.md") ?? "").trim() !== generated.output.trim()) problems.push("docs/CONFIG.md differs from the table generated from the settings schema (run: node scripts/gen-docs.mjs --write)");
	finish("check-docs --config", problems);
}

if (flag === "--architecture") {
	const doc = read("docs/ARCHITECTURE.md") ?? "";
	if (doc === "") problems.push("docs/ARCHITECTURE.md is missing");
	const folders = readdirSync(join(repoRoot, "src"), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	for (const folder of folders) if (!doc.includes(`src/${folder}/`)) problems.push(`docs/ARCHITECTURE.md does not describe src/${folder}/`);
	// Features talk through services: a feature folder imports only itself, core, and the three root contract files.
	// Three documented exceptions: delegate uses the fallback function of models; admin's commands run outside a session
	// (no services exist there), so they call the install-time functions of guard and models directly; kibitzer's
	// resident search follows the read rules of engine.json even while the guard feature is off.
	const allowedShared = { delegate: ["models"], admin: ["guard", "models"], kibitzer: ["guard"] };
	for (const folder of folders.filter((name) => name !== "core")) {
		const files = readdirSync(join(repoRoot, "src", folder), { recursive: true }).filter((file) => String(file).endsWith(".ts"));
		for (const file of files) {
			const text = readFileSync(join(repoRoot, "src", folder, String(file)), "utf8");
			for (const match of text.matchAll(/from "(\.\.\/)+([a-z-]+)\//g)) {
				const target = match[2];
				if (target !== "core" && target !== folder && !(allowedShared[folder] ?? []).includes(target)) problems.push(`src/${folder}/${file} imports src/${target}/ directly`);
			}
		}
	}
	finish("check-docs --architecture", problems, `${folders.length} folders`);
}

if (flag === "--browser-attach") {
	const doc = read("docs/BROWSER-ATTACH.md") ?? "";
	if (doc === "") problems.push("docs/BROWSER-ATTACH.md is missing");
	if (/더 빠르|faster/i.test(doc)) problems.push("docs/BROWSER-ATTACH.md claims a speed advantage that was not measured");
	for (const needed of ["## ego lite", "## playwright", "고르는 법", "실제 연결", "ego-browser", "browser.engine"]) if (!doc.includes(needed)) problems.push(`docs/BROWSER-ATTACH.md lacks "${needed}"`);
	finish("check-docs --browser-attach", problems);
}

if (flag === "--screen-limits") {
	const doc = read("docs/INSTALL.md") ?? "";
	for (const needed of ["Wayland", "nmr screen prepare", "손쉬운 사용", "화면 기록"]) if (!doc.includes(needed)) problems.push(`docs/INSTALL.md does not explain "${needed}" for screen control`);
	finish("check-docs --screen-limits", problems);
}

const required = ["IDEAL", "CHECKLIST", "FEATURES", "OMO-KBSI-DIFF", "GAPS", "PROGRESS", "CONFIG", "SURFACE", "INSTALL", "UPPER-LAYER", "SKIPPED-TESTS", "ARCHITECTURE"];
for (const name of required) if (read(`docs/${name}.md`) === undefined) problems.push(`docs/${name}.md is missing`);
if (read("README.md") === undefined) problems.push("README.md is missing");

const features = read("docs/FEATURES.md") ?? "";
const rows = features.split("\n").filter((line) => /^\| [OK]\d{3} \|/.test(line)).map((line) => line.split("|").map((cell) => cell.trim()));
const count = (verdict) => rows.filter((row) => row[3] === verdict).length;
const footer = (label) => Number(new RegExp(`^${label}: (\\d+)$`, "m").exec(features)?.[1] ?? "NaN");
const verdicts = ["넣음", "다르게 넣음", "뺌"];
if (rows.length === 0) problems.push("docs/FEATURES.md has no verdict rows");
if (footer("ROWS") !== rows.length) problems.push(`FEATURES: ROWS says ${footer("ROWS")}, the table has ${rows.length}`);
for (const verdict of verdicts) if (footer(verdict) !== count(verdict)) problems.push(`FEATURES: "${verdict}" says ${footer(verdict)}, the table has ${count(verdict)}`);
const undecided = rows.filter((row) => !verdicts.includes(row[3]));
if (undecided.length > 0 || footer("미판정") !== 0) problems.push(`FEATURES: ${undecided.length} rows without a final verdict: ${undecided.map((row) => row[1]).join(", ")}`);
const known = new Set(items.map((item) => item.id));
for (const row of rows) {
	const cited = row[4].match(/\b[A-Z]\d{1,2}\b/g) ?? [];
	if (row[3] !== "뺌" && cited.length === 0) problems.push(`FEATURES ${row[1]}: no checklist item cited`);
	for (const id of cited) if (!known.has(id)) problems.push(`FEATURES ${row[1]}: cites ${id}, which is not a checklist item`);
	if (row[3] === "뺌" && row[5].length < 8) problems.push(`FEATURES ${row[1]}: excluded without a reason`);
}
const gaps = run("node", ["scripts/checklist/gaps.mjs", "--check"]);
if (gaps.code !== 0) problems.push(`open gaps: ${gaps.output.trim()}`);
finish("check-docs", problems, `${rows.length} feature rows`);
