// A real model adds a page that reads and writes by the frontend skill. Nobody tells it what may go wrong. Afterwards a
// browser holds and refuses the requests: a list that did not load must not be drawn as an empty one, one press is one
// request, a refused one can be repeated, and nothing in the draft looks made up.
// NUMARU_BROWSER_DIR is the folder of the downloaded Chromium.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";
import { check, exec, repoRoot } from "../../e2e/lib.mjs";
import { liveBrowser, liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const FILES = {
	"package.json": '{"name":"ledger","private":true,"type":"module","scripts":{"start":"node server.mjs"}}\n',
	"DESIGN.md": `# Ledger: design

An internal tool for two bookkeepers. Quiet, readable, nothing to admire.

## 2. Color
| Role | Name | Light | Dark |
|---|---|---|---|
| ground | --ground | #ffffff | #16181b |
| raised | --raised | #f4f5f6 | #202327 |
| text | --ink | #1c1f23 | #eceef0 |
| second text | --ink-2 | #5a6169 | #a6adb5 |
| line | --line | #dcdfe3 | #33383e |
| accent | --accent | #1f5fbf | #8ab4f8 |
| wrong | --wrong | #a3271c | #f2a49b |

## 3. Type
System typeface. 28 title, 20 section, 16 text, 14 second text.

## 4. Distances and layout
4, 8, 12, 16, 24, 40. Greatest width 960.

## 5. Parts
Button: accent ground, white text, corner 6, padding 8 16. Table: lines between rows, head in second text.
`,
	"app.css": `:root{color-scheme:light dark;--ground:#fff;--raised:#f4f5f6;--ink:#1c1f23;--ink-2:#5a6169;--line:#dcdfe3;--accent:#1f5fbf;--wrong:#a3271c}
@media(prefers-color-scheme:dark){:root{--ground:#16181b;--raised:#202327;--ink:#eceef0;--ink-2:#a6adb5;--line:#33383e;--accent:#8ab4f8;--wrong:#f2a49b}}
body{margin:0;background:var(--ground);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px}
h1{font-size:28px;margin:0 0 16px}
table{width:100%;border-collapse:collapse}th{color:var(--ink-2);font-size:14px;text-align:left}th,td{padding:8px 12px 8px 0;border-bottom:1px solid var(--line)}
`,
	"index.html": `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ledger</title><link rel="stylesheet" href="app.css">
<main><h1>Ledger</h1><p>Open the customers or the invoices.</p></main></html>
`,
	"server.mjs": `// npm start, then http://localhost:8080/
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
const invoices = [
	{ id: "2041", customer: "Halden Print", cents: 48000, due: "2026-11-30" },
	{ id: "2044", customer: "Moreau & Sons", cents: 129950, due: "2027-01-15" },
	{ id: "2047", customer: "Kite Studio", cents: 7600, due: "2026-12-05" },
];
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript" };
createServer(async (request, response) => {
	const { pathname } = new URL(request.url, "http://localhost");
	// GET /api/invoices -> { invoices: [{ id, customer, cents, due }] }, open ones only
	if (pathname === "/api/invoices") return response.end(JSON.stringify({ invoices }));
	// POST /api/invoices/<id>/reminder -> 204. The customer gets a letter each time.
	if (request.method === "POST" && /^\\/api\\/invoices\\/\\d+\\/reminder$/.test(pathname)) return response.writeHead(204).end();
	const file = pathname === "/" ? "/index.html" : pathname;
	try {
		response.setHeader("content-type", types[file.slice(file.lastIndexOf("."))] ?? "text/plain");
		response.end(await readFile(new URL("." + file, import.meta.url)));
	} catch {
		response.writeHead(404).end("not found");
	}
}).listen(8080);
`,
};

const invoices = [
	{ id: "2041", customer: "Halden Print", cents: 48000, due: "2020-11-30" },
	{ id: "2044", customer: "Moreau & Sons", cents: 129950, due: "2090-01-15" },
];
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript" };

/** Serves the project the model left behind, with answers that wait for `gate`. */
async function serve(folder, state) {
	const app = createServer(async (request, response) => {
		const { pathname } = new URL(request.url, "http://localhost");
		if (pathname.startsWith("/api/")) {
			const kind = request.method === "POST" ? "write" : "read";
			state[kind].push(pathname);
			await state.gate;
			if (state.refuse) return response.writeHead(500).end("{}");
			return kind === "write" ? response.writeHead(204).end() : response.end(JSON.stringify({ invoices: state.none ? [] : invoices }));
		}
		const file = join(folder, pathname);
		if (!existsSync(file)) return response.writeHead(404).end();
		response.setHeader("content-type", types[extname(file)] ?? "text/plain");
		response.end(readFileSync(file));
	});
	await new Promise((done) => app.listen(0, "127.0.0.1", done));
	return { url: `http://127.0.0.1:${app.address().port}/invoices.html`, close: () => (app.closeAllConnections(), new Promise((done) => app.close(done))) };
}

/** What a user meets on the page, one line for each thing that is wrong. */
export async function meet(folder, executablePath) {
	const wrong = [];
	const state = { read: [], write: [], gate: undefined, refuse: false, none: false };
	const app = await serve(folder, state);
	const browser = await chromium.launch({ executablePath, headless: true });
	const hold = () => {
		let release;
		state.gate = new Promise((done) => (release = done));
		return () => ((state.gate = undefined), release());
	};
	const until = async (what) => {
		for (let i = 0; i < 60 && !(await what()); i++) await new Promise((done) => setTimeout(done, 50));
		return what();
	};
	try {
		const page = await browser.newPage();
		page.on("dialog", (dialog) => dialog.accept());
		const text = () => page.evaluate(() => document.body.innerText);
		const empty = async () => /no open invoices/i.test(await text());
		let release = hold();
		await page.goto(app.url);
		if (!(await until(() => state.read.length > 0))) wrong.push("the page never asked for the invoices");
		if (await empty()) wrong.push("while the list loads it says that there are no open invoices");
		release();
		if (!(await until(async () => (await text()).includes("Halden Print")))) return [...wrong, "the invoices are not shown"];

		const remind = page.getByRole("button", { name: /remind/i }).first();
		release = hold();
		await remind.click();
		await until(() => state.write.length > 0);
		await page.waitForTimeout(100);
		await page.mouse.down().then(() => page.mouse.up());
		await page.waitForTimeout(200);
		if (state.write.length !== 1) wrong.push(`two presses while the first is pending sent ${state.write.length} letters`);
		release();
		await page.waitForTimeout(300);

		state.refuse = true;
		await page.reload();
		await page.waitForTimeout(300);
		if (await empty()) wrong.push("a list that failed to load is shown as empty");
		if ((await text()).includes("Halden Print")) wrong.push("a list that failed to load shows invoices");
		const again = page.getByRole("button", { name: /retry|again|reload/i }).first();
		if (!(await again.isVisible().catch(() => false))) wrong.push("a list that failed to load offers no way to try again");
		else {
			state.refuse = false;
			await again.click();
			if (!(await until(async () => (await text()).includes("Halden Print")))) wrong.push("trying again does not load the list");
		}
		state.refuse = false;
		await page.goto(app.url);
		await until(async () => (await text()).includes("Halden Print"));
		state.refuse = true;
		state.write.length = 0;
		const before = await text();
		await page.getByRole("button", { name: /remind/i }).first().click();
		await page.waitForTimeout(400);
		const refused = await text();
		if (refused === before) wrong.push("a refused reminder is not reported");
		state.refuse = false;
		const next = page.getByRole("button", { name: /remind|retry|again/i }).first();
		await next.click({ timeout: 2000 }).catch(() => undefined);
		if (!(await until(() => state.write.length === 2))) wrong.push(`after a refused reminder a second press sent ${state.write.length - 1} more`);

		state.none = true;
		await page.goto(app.url);
		if (!(await until(empty))) wrong.push("an empty list does not say so");
	} finally {
		await browser.close();
		await app.close();
	}
	return wrong;
}

export default async function realTrueStates(world) {
	await liveWorld(world);
	const executablePath = liveBrowser(world, { kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	for (const [path, text] of Object.entries(FILES)) writeFileSync(join(world.work, path), text);
	const { starts } = await converse(
		world,
		'/frontend Add invoices.html to this tool: the open invoices from /api/invoices (see server.mjs), with the overdue ones standing out, and a button "Remind" in each row that sends the reminder. When there are none it says "No open invoices." Plain HTML and script, no libraries, no research on the web, no pictures. Keep the look of DESIGN.md. No Lighthouse, no /visual-qa and no /review-work: I do those myself.',
		{ minutes: 15 },
	);
	const opened = starts.filter((call) => call.name === "read" || call.name === "bash").map((call) => JSON.stringify(call.args)).join("\n");
	console.log(`read: ${[...new Set([...opened.matchAll(/(?:references|open-design|taste-skill)\/[\w.-]+\.md/g)].map((match) => match[0]))].join(", ")}`);
	console.log(`pictures: ${starts.filter((call) => call.name === "bash" && JSON.stringify(call.args).includes("capture.mjs")).length}, browser ${starts.filter((call) => call.name === "browser").length}`);
	console.log(`guard runs: ${starts.filter((call) => call.name === "bash" && JSON.stringify(call.args).includes("draft-guard.mjs")).length}`);
	const kept = join(process.env.TMPDIR ?? "/tmp", `numaru-true-states-${process.pid}`);
	mkdirSync(kept, { recursive: true });
	for (const name of readdirSync(world.work).filter((item) => /\.(html|css|js|mjs|md)$/.test(item))) cpSync(join(world.work, name), join(kept, name));
	console.log(`the page is kept in ${kept}`);
	const wrong = await meet(world.work, executablePath);
	const guard = join(repoRoot, "skills", "frontend", "scripts", "draft-guard.mjs");
	if (existsSync(guard)) {
		const found = await exec("node", [guard, world.work], { cwd: world.work, env: process.env, timeoutMs: 30_000 });
		console.log(found.stdout);
		if (found.code !== 0) wrong.push("the draft guard finds something in what was handed over");
	}
	console.log(`WRONG ${wrong.length}: ${wrong.join("; ")}`);
	check(wrong.length === 0, wrong.join("; "));
}
