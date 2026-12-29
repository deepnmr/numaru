// A real model builds a small page by the frontend skill: reads the texts it is led to, writes DESIGN.md first, measures.
// NUMARU_LIVE_LIGHTHOUSE is a node_modules folder with Lighthouse, NUMARU_LIVE_BROWSER a whole Chrome.
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

export default async function realFrontend(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	writeFileSync(join(world.work, "package.json"), '{"name":"nook","private":true,"type":"module"}\n');
	const browsers = join(world.home, ".numaru", "browser", "browsers");
	mkdirSync(browsers, { recursive: true });
	writeFileSync(join(browsers, "chrome"), `#!/bin/sh\nexec "${process.env.NUMARU_LIVE_BROWSER}" "$@"\n`, { mode: 0o755 });
	symlinkSync(process.env.NUMARU_LIVE_LIGHTHOUSE, join(world.work, "node_modules"));
	const port = 8791 + (process.pid % 200);
	const run = await converse(
		world,
		`/frontend Build a one-page site for Nook, a small tea shop: calm, like paper. One index.html with its styles inside, no libraries, no pictures from the web, no network research. Serve it with python3 on port ${port}, measure it once with the skill's Lighthouse script (--runs 1), repair what costs points, stop the server. I will do /visual-qa and /review-work myself.`,
		{ minutes: 22 },
	);
	const calls = run.starts.map((call) => ({ name: call.name, text: JSON.stringify(call.args) }));
	const opened = calls.filter((call) => call.name === "read" || call.name === "bash").map((call) => call.text).join("\n");
	const read = [...new Set([...opened.matchAll(/(?:references|open-design|taste-skill)\/[\w.-]+\.md/g)].map((match) => match[0]))];
	console.log(`read: ${read.join(", ")}`);
	const site = readdirSync(world.work, { recursive: true }).find((path) => /(^|\/)index\.html$/.test(path) && !path.includes("node_modules"));
	check(site, "there is a page");
	const beside = join(world.work, site, "..");
	const design = readFileSync(join(beside, "DESIGN.md"), "utf8");
	const html = readFileSync(join(beside, "index.html"), "utf8");
	console.log(design.slice(0, 3000));
	writeFileSync(join(process.env.TMPDIR ?? "/tmp", "numaru-live-frontend.html"), html);
	check(["design", "quality"].every((name) => new RegExp(`[^\\w-]${name}\\.md`).test(opened)), "design and quality were read");
	check(read.some((path) => path.startsWith("open-design/")) && read.some((path) => path.startsWith("taste-skill/")), "one brand design and one style guide were read");
	const wrote = (name) => run.starts.findIndex(({ name: tool, args }) => (tool === "write" ? args.path.endsWith(name) : tool === "bash" && new RegExp(`(>|tee) *\\S*${name}`).test(args.command)));
	check(wrote("DESIGN.md") >= 0 && wrote("DESIGN.md") < wrote("index.html"), "DESIGN.md came before the page");
	check([1, 2, 3, 4, 5, 6, 7, 8].every((number) => new RegExp(`^## ${number}\\.`, "m").test(design)), "all eight sections");
	check(/--[a-z-]+:/.test(html) && /prefers-reduced-motion|^(?!.*(animation|transition))/s.test(html), "named values, and a calm version of what moves");
	check(!/border-left:\s*[2-9]px/.test(html), "no colored stripe");
	const reports = readdirSync(world.work, { recursive: true }).filter((path) => /lighthouse.*\.json$/.test(path));
	check(reports.length >= 2, `it was measured on phone and desktop: ${reports.join(", ")}`);
}
