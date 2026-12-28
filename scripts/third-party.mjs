#!/usr/bin/env node
// Material of other projects that ships with some skills, unchanged and under its own licenses.
//   node scripts/third-party.mjs            compares each folder of third-party/ with its SOURCES.json
//   node scripts/third-party.mjs --fetch    takes every file again from the pinned commits on GitHub
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { repoRoot } from "./lib/run.mjs";

const library = join(repoRoot, "third-party");
const words = (text) => text.trim().split(/\s+/);

const brands = words(`airbnb airtable apple binance bmw bugatti cal claude clay clickhouse cohere coinbase composio cursor elevenlabs expo
	ferrari figma framer hashicorp ibm intercom kraken lamborghini linear.app lovable mastercard meta minimax mintlify miro mistral.ai
	mongodb nike notion nvidia ollama opencode.ai pinterest playstation posthog raycast renault replicate resend revolut runwayml sanity
	sentry shopify spacex spotify starbucks stripe supabase superhuman tesla theverge together.ai uber vercel vodafone voltagent warp
	webflow wired wise x.ai zapier`);
const tasteSkills = words(`taste-skill gpt-tasteskill minimalist-skill brutalist-skill soft-skill redesign-skill image-to-code-skill
	output-skill stitch-skill imagegen-frontend-web imagegen-frontend-mobile`);
const tables = words("app-interface charts colors icons landing products react-performance styles typography ui-reasoning ux-guidelines");
const stacks = words("astro flutter html-tailwind jetpack-compose nextjs nuxt-ui nuxtjs react-native react shadcn svelte swiftui vue");
const methods = words(`accessible-content adaptive-interfaces cognitive-accessibility design-debate design-debt-tracker design-handoff
	design-md design-retrospective design-review design-system-alignment designpowers-critique heuristic-evaluation inclusive-personas
	inspiration-scouting interaction-design motion-choreography research-planning responsive-patterns synthetic-user-testing
	taste-feedback taste-report token-architecture ui-composition usability-testing verification-before-shipping voice-and-tone
	writing-design-plans`);
const roles = words(`accessibility-reviewer content-writer design-builder design-critic design-lead design-scout design-strategist
	heuristic-evaluator inspiration-scout motion-designer`);
const each = (names, target, source) => names.map((name) => [target(name), source(name)]);
const database = "src/ui-ux-pro-max";

/** Folder of a skill, then project folder: where it comes from, and [our name, name there] for each file. */
const frontend = {
	"open-design": {
		repository: "nexu-io/open-design",
		commit: "6afe7eae156bfa29251a51fd0636649c257f7444",
		license: "Apache-2.0",
		files: [["LICENSE", "LICENSE"], ...each(brands, (name) => `${name}.md`, (name) => `design-systems/${name.replaceAll(".", "-")}/DESIGN.md`)],
	},
	// open-design took its brand files from here.
	"awesome-design-md": {
		repository: "VoltAgent/awesome-design-md",
		commit: "990a5dcc995de6690a4af28ad65c2cad0b2eb475",
		license: "MIT",
		files: [["LICENSE", "LICENSE"]],
	},
	"taste-skill": {
		repository: "Leonxlnx/taste-skill",
		commit: "b17742737e796305d829b3ad39eda3add0d79060",
		license: "MIT",
		files: [
			["LICENSE", "LICENSE"],
			...each(tasteSkills, (name) => `${name}.md`, (name) => `skills/${name}/SKILL.md`),
			["imagegen-brandkit.md", "skills/brandkit/SKILL.md"],
			["stitch-design-example.md", "skills/stitch-skill/DESIGN.md"],
		],
	},
	"ui-ux-pro-max": {
		repository: "nextlevelbuilder/ui-ux-pro-max-skill",
		commit: "f32d6a61cdf0bfd57404c45854583fd19ff95088",
		license: "MIT",
		files: [
			["LICENSE", "LICENSE"],
			["README.md", ".claude/skills/ui-ux-pro-max/SKILL.md"],
			...each(["core", "design_system", "search"], (name) => `scripts/${name}.py`, (name) => `${database}/scripts/${name}.py`),
			...each(tables, (name) => `data/${name}.csv`, (name) => `${database}/data/${name}.csv`),
			...each(stacks, (name) => `data/stacks/${name}.csv`, (name) => `${database}/data/stacks/${name}.csv`),
		],
	},
	designpowers: {
		repository: "Owl-Listener/designpowers",
		commit: "cb00757da9d554591fa78d27aa1854d60a05c4f7",
		license: "MIT",
		files: [
			["LICENSE", "LICENSE"],
			...each(methods, (name) => `skills/${name}.md`, (name) => `skills/${name}/SKILL.md`),
			...each(roles, (name) => `agents/${name}.md`, (name) => `agents/${name}.md`),
		],
	},
};

const astGrep = {
	"ast-grep-skill": {
		repository: "code-yeongyu/ast-grep-skill",
		commit: "3148c69c370a51afb661b9f37879c0bd7cf0cc3b",
		license: "MIT",
		files: [["LICENSE", "LICENSE"], ...each(words("cli install patterns pitfalls recipes sgconfig yaml-rules"), (name) => `${name}.md`, (name) => `references/${name}.md`)],
	},
};

const ultimateBrowsing = {
	"insane-search": {
		repository: "fivetaku/insane-search",
		commit: "019ee16bbf471595f9b67b164e4a92208183af2d",
		license: "MIT",
		files: [["LICENSE", "LICENSE"], ...each(words("fallback jina json-api media metadata naver playwright public-api rss tls-impersonate twitter"), (name) => `${name}.md`, (name) => `skills/insane-search/references/${name}.md`)],
	},
	"agent-reach": {
		repository: "Panniantong/Agent-Reach",
		commit: "7acf3c1367f458acedebd4207981d69f2812956f",
		license: "MIT",
		files: [["LICENSE", "LICENSE"], ["router.md", "agent_reach/skill/SKILL.md"], ...each(words("search social career dev web video"), (name) => `${name}.md`, (name) => `agent_reach/skill/references/${name}.md`)],
	},
};

const skills = { frontend, "ast-grep": astGrep, "ultimate-browsing": ultimateBrowsing };

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

async function download(url) {
	for (let attempt = 1; ; attempt++) {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
			if (response.ok) return Buffer.from(await response.arrayBuffer());
			throw new Error(String(response.status));
		} catch (error) {
			if (attempt === 3) throw new Error(`${url}: ${error.message}`, { cause: error });
		}
	}
}

async function fetchAll(folder, projects) {
	const record = {};
	const found = [];
	for (const [name, { repository, commit, license, files }] of Object.entries(projects)) {
		record[name] = { repository: `https://github.com/${repository}`, commit, license, files: {} };
		for (let index = 0; index < files.length; index += 12) {
			const part = await Promise.all(files.slice(index, index + 12).map(async ([to, from]) => ({ to, from, data: await download(`https://raw.githubusercontent.com/${repository}/${commit}/${from}`) })));
			for (const { to, from, data } of part) {
				record[name].files[to] = { from, sha256: sha256(data) };
				found.push([join(folder, name, to), data]);
			}
		}
	}
	// Only when everything has arrived.
	rmSync(folder, { recursive: true, force: true });
	for (const [path, data] of found) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, data);
	}
	writeFileSync(join(folder, "SOURCES.json"), `${JSON.stringify(record, null, "\t")}\n`);
	console.log(`third-party: ${found.length} files taken for ${folder.slice(library.length + 1)}`);
}

function compare(folder) {
	const problems = [];
	const sources = join(folder, "SOURCES.json");
	if (!existsSync(sources)) return ["SOURCES.json is missing"];
	const expected = new Map([["SOURCES.json", undefined]]);
	for (const [name, { files }] of Object.entries(JSON.parse(readFileSync(sources, "utf8")))) for (const [file, { sha256: sum }] of Object.entries(files)) expected.set(`${name}/${file}`, sum);
	for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const file = join(entry.parentPath, entry.name).slice(folder.length + 1);
		if (!expected.has(file)) problems.push(`${file}: not in SOURCES.json`);
	}
	for (const [file, sum] of expected) {
		const path = join(folder, file);
		if (!existsSync(path)) problems.push(`${file}: missing`);
		else if (sum !== undefined && sha256(readFileSync(path)) !== sum) problems.push(`${file}: changed`);
	}
	return problems;
}

const problems = [];
for (const [skill, projects] of Object.entries(skills)) {
	const folder = join(library, skill);
	if (process.argv.includes("--fetch")) await fetchAll(folder, projects);
	for (const problem of compare(folder)) problems.push(`${skill}/${problem}`);
}
for (const entry of readdirSync(library, { withFileTypes: true })) if (!(entry.name in skills)) problems.push(`${entry.name}: no skill names it`);
for (const problem of problems) console.error(`third-party: ${problem}`);
if (problems.length === 0) console.log("third-party: every file is as its project published it");
process.exitCode = problems.length === 0 ? 0 : 1;
