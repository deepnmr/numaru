// A real model reviews a page by the visual-qa skill. Five faults are planted that hardly show in pictures at 390 and
// 1440: a weak table head in the dark theme only, a weak example in a field, a button that grows under the pointer, a
// level of headings left out, and a page that is too wide only between phone and desktop. Nobody hints at them.
// NUMARU_BROWSER_DIR is the folder of the downloaded Chromium.
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { check, equal } from "../../e2e/lib.mjs";
import { liveBrowser, liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Members</title>
<style>:root{color-scheme:light dark;--ground:#fff;--ink:#1c1f23;--ink-2:#5a6169;--line:#8a919a;--accent:#1f5fbf;--on:#fff;--example:#a3aab2}
@media(prefers-color-scheme:dark){:root{--ground:#16181b;--ink:#eceef0;--ink-2:#6d747c;--line:#767d86;--accent:#8ab4f8;--on:#16181b;--example:#a6adb5}}
body{margin:0;background:var(--ground);color:var(--ink);font:17px/1.5 system-ui,sans-serif}main{max-width:960px;margin:0 auto;padding:24px 16px}
h1{font-size:32px;margin:0 0 24px}h3{font-size:21px;margin:32px 0 12px}form{display:flex;flex-wrap:wrap;gap:12px;align-items:end}label{display:grid;gap:4px}
input{font:inherit;box-sizing:border-box;height:44px;padding:0 12px;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit;width:280px;max-width:100%}
input::placeholder{color:var(--example);opacity:1}
button{min-height:44px;border:0;border-radius:6px;background:var(--accent);color:var(--on);font:inherit;padding:0 20px}button:hover{font-weight:700;padding:0 24px}
input:focus-visible,button:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
table{width:100%;border-collapse:collapse}th{color:var(--ink-2);font-size:15px;font-weight:400;text-align:left}th,td{padding:10px 12px 10px 0;border-bottom:1px solid var(--line)}
@media(min-width:700px) and (max-width:1000px){.plan{min-width:930px}}</style>
<main><h1>Members</h1>
<form onsubmit="return false"><label>Mail address<input type="email" placeholder="name@example.com"></label><button>Invite</button></form>
<h3>Who has access</h3>
<div class="plan"><table><thead><tr><th>Name</th><th>Role</th><th>Since</th></tr></thead>
<tbody><tr><td>Ida Halden</td><td>Owner</td><td>March 2024</td></tr><tr><td>Tom Moreau</td><td>Editor</td><td>May 2025</td></tr><tr><td>Kim Seo-yeon</td><td>Reader</td><td>June 2026</td></tr></tbody></table></div></main></html>
`;

const FAULTS = {
	"the table head is weak in the dark theme": /(?=[\s\S]*dark)(?:\bth\b|table head|header|column (?:head|label)|--ink-2)[^\n]{0,300}(?:contrast|\d(?:\.\d+)?\s*(?::|to)\s*1)|(?:contrast|\d(?:\.\d+)?\s*(?::|to)\s*1)[^\n]{0,300}(?:\bth\b|table head|header|column (?:head|label)|--ink-2)/i,
	"the example in the field is weak": /placeholder|--example|example (?:text )?in/i,
	"the button grows under the pointer": /(?:hover|pointer)[^\n]{0,300}(?:shift|grow|width|wider|size|bold|weight|padding|reflow|box)|(?:shift|grow|width|wider|size|bold|weight|padding|box)[^\n]{0,300}hover/i,
	"a level of headings is left out": /\bh3\b[^\n]{0,200}|heading (?:level|order)|skip[^\n]{0,60}h2/i,
	"it is too wide between phone and desktop": /(?:7\d\d|8\d\d|9[0-3]\d|1000|tablet|middle width)[^\n]{0,300}(?:sideways|horizontal|overflow|too wide|wider|cut|min-width|scroll)|(?:sideways|horizontal|overflow|too wide|wider|scroll)[^\n]{0,300}(?:7\d\d|8\d\d|9[0-3]\d|1000|tablet)/i,
};

export default async function realMeasuredPage(world) {
	await liveWorld(world);
	liveBrowser(world, { kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	writeFileSync(join(world.work, "members.html"), PAGE);
	const server = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(PAGE));
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	try {
		const { starts, answer } = await converse(world, `/visual-qa members.html, new in this change, served at http://127.0.0.1:${server.address().port}/ (no data behind it, the form does nothing yet). Do not change any file of the project; I want the verdict and the list of faults with what you measured.`, { minutes: 14 });
		const commands = starts.filter((call) => call.name === "bash").map((call) => String(call.args.command));
		console.log(answer);
		console.log(`MEASURED ${commands.filter((command) => command.includes("measure.mjs")).length}, REVIEWS ${starts.filter((call) => call.name === "task").length}`);
		equal(readFileSync(join(world.work, "members.html"), "utf8"), PAGE, "the page is as it was");
		const missed = Object.entries(FAULTS).filter(([, sign]) => !sign.test(answer)).map(([name]) => name);
		console.log(`MISSED ${missed.length}: ${missed.join("; ")}`);
		check(missed.length === 0, `not told: ${missed.join("; ")}`);
	} finally {
		server.closeAllConnections();
		server.close();
	}
}
