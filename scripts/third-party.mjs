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

const looks = words(`agentic airbnb airtable ant apple application arc artistic atelier-zero bento binance bmw bmw-m bold brutalism bugatti cafe
	cal canva cisco claude clay claymorphism clean clickhouse cloudflare-kumo cohere coinbase colorful composio contemporary
	corporate cosmic creative cursor dashboard default discord dithered doodle dramatic duolingo editorial elegant elevenlabs
	energetic enterprise expo expressive fantasy ferrari figma flat framer friendly futuristic github glassmorphism gradient
	hashicorp hud huggingface ibm intercom kami kraken lamborghini levels linear.app lingo loom lovable luxury mastercard material
	meta minimal minimax mintlify miro mission-control mistral.ai modern mongodb mono neobrutalism neon neumorphism nike notion
	nvidia ollama openai opencode.ai pacman paper perplexity perspective pinterest playstation posthog premium professional
	publication raycast refined renault replicate resend retro revolut runwayml sanity sentry shadcn shopify simple skeumorphism
	slack sleek spacex spacious spotify starbucks storytelling stripe supabase superhuman tesla tetris theverge together.ai
	tom-modern totality-festival trading-terminal uber urdu vercel vibrant vintage vodafone voltagent warm-editorial warp webex
	webflow wechat wired wise x.ai xiaohongshu zapier`);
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
const licenseOnly = (repository, commit) => ({ repository, commit, license: "MIT", files: [["LICENSE", "LICENSE"]] });
const database = "src/ui-ux-pro-max";

/** Folder of a skill, then project folder: where it comes from, and [our name, name there] for each file. */
const frontend = {
	"open-design": {
		repository: "nexu-io/open-design",
		commit: "cf58d3857424853f2307c92566c48cdd314c2c12",
		license: "Apache-2.0",
		files: [["LICENSE", "LICENSE"], ...each(looks, (name) => `${name}.md`, (name) => `design-systems/${name.replaceAll(".", "-")}/DESIGN.md`)],
	},
	// Where open-design took or adapted its files from, as far as it says so.
	"awesome-design-md": {
		repository: "VoltAgent/awesome-design-md",
		commit: "990a5dcc995de6690a4af28ad65c2cad0b2eb475",
		license: "MIT",
		files: [["LICENSE", "LICENSE"]],
	},
	"awesome-design-skills": licenseOnly("bergside/awesome-design-skills", "f631a09b4fcc0166f2e2c1a8c81906ef680c57e8"),
	kami: licenseOnly("tw93/kami", "6cafcbccc200dc0bed295219915a3c8034150501"),
	"tom-modern": licenseOnly("Tom-Opencart/tom-modern-html-style-rule", "d2bcc20ffbf0447227e53bb5605af7d7605c6729"),
	kumo: licenseOnly("cloudflare/kumo", "0c5832575c99988917b81cd752002e10f3dc9c7a"),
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
	// From 2.6 on the project has this guide, and no longer most of those above. Its new main guide needs scripts of its own.
	"taste-copywriting": {
		repository: "Leonxlnx/taste-skill",
		commit: "bada7b70eb0c0f0d59ebfeac5c3022d54646b0eb",
		license: "MIT",
		files: [["LICENSE", "LICENSE"], ["taste-copywriting.md", "skills/taste-copywriting/SKILL.md"]],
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
		commit: "3870170c68db654261d5d0aaafe9f18e1d68c149",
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

/** Material of the programming skill: the documentation of TLA-ts, which checks the order of concurrent steps. */
const programming = {
	"t3code-oxlint": {
		repository: "pingdotgg/t3code",
		commit: "d7f3b72548a205de52c851a540471607f56ec889",
		license: "MIT",
		files: [["LICENSE", "LICENSE"], ...each(words("no-em-dash-copy no-em-dash-copy.test require-suppression-reason require-suppression-reason.test"), (name) => `${name}.ts`, (name) => `oxlint-plugin-t3code/rules/${name}.ts`)],
	},
	"tla-ts": {
		repository: "aidenybai/tla-ts",
		commit: "1a2e24702cb443867503ac5a30c705364fcbe393",
		license: "MIT",
		files: [
			["LICENSE", "LICENSE"],
			["tla-skill.md", "skills/tla/SKILL.md"],
			["state-and-actions.md", "packages/website/docs/state-and-actions.md"],
			["invariants.md", "packages/website/docs/invariants.md"],
			["types-and-bounds.md", "packages/website/docs/types-and-bounds.md"],
			["separate-models.md", "packages/website/docs/separate-models.md"],
			["reading-a-failure.md", "packages/website/docs/reading-a-failure.md"],
			["limits.md", "packages/website/docs/limits.md"],
			["finding-a-race.md", "packages/website/docs/finding-a-race.md"],
			["cli.md", "packages/website/docs/cli.md"],
		],
	},
};

const skills = { frontend, "ast-grep": astGrep, programming, "ultimate-browsing": ultimateBrowsing };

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
