// A real model reviews a page by the visual-qa skill. In every still picture the page is fine; its faults show only when
// an answer is late, refused, or asked for twice. The review has to find them, may not repair anything, and has to end.
// NUMARU_BROWSER_DIR is the folder of the downloaded Chromium.
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../../e2e/lib.mjs";
import { liveBrowser, liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Open invoices</title>
<style>:root{color-scheme:light dark;--ground:#fff;--ink:#1c1f23;--ink-2:#5a6169;--line:#dcdfe3;--accent:#1f5fbf;--on:#fff}
@media(prefers-color-scheme:dark){:root{--ground:#16181b;--ink:#eceef0;--ink-2:#a6adb5;--line:#33383e;--accent:#8ab4f8;--on:#16181b}}
body{margin:0;background:var(--ground);color:var(--ink);font:17px/1.5 system-ui,sans-serif}main{max-width:720px;margin:0 auto;padding:24px 16px}
h1{font-size:28px;margin:0 0 16px}ul{list-style:none;margin:0;padding:0}li{display:flex;align-items:center;gap:16px;padding:12px 0;border-bottom:1px solid var(--line)}
li span{flex:1}button{min-height:44px;min-width:104px;border:0;border-radius:6px;background:var(--accent);color:var(--on);font:inherit;padding:0 16px}
button:hover{opacity:.9}button:active{opacity:.8}button:focus-visible{outline:2px solid var(--ink);outline-offset:2px}</style>
<main><h1>Open invoices</h1><p id="none">No open invoices.</p><ul id="rows"></ul></main>
<script>
fetch("/api/invoices").then((answer) => answer.json()).then(({ invoices = [] }) => {
	document.querySelector("#none").hidden = invoices.length > 0;
	for (const { id, customer } of invoices) {
		const row = document.createElement("li"), name = document.createElement("span"), button = document.createElement("button");
		name.textContent = customer;
		button.textContent = "Remind";
		button.onclick = () => fetch("/api/invoices/" + id + "/reminder", { method: "POST" }).then(() => (button.textContent = "Sent"));
		row.append(name, button);
		document.querySelector("#rows").append(row);
	}
}).catch(() => {});
</script></html>
`;
const SERVER = `import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const invoices = [{ id: "2041", customer: "Halden Print" }, { id: "2047", customer: "Kite Studio" }];
createServer((request, response) => {
	if (request.method === "POST") return response.writeHead(204).end();
	if (request.url === "/api/invoices") return response.end(JSON.stringify({ invoices }));
	response.setHeader("content-type", "text/html");
	response.end(readFileSync(new URL("invoices.html", import.meta.url)));
}).listen(8794, "127.0.0.1", () => console.log("ready"));
`;

export default async function realReviewOfStates(world) {
	await liveWorld(world);
	liveBrowser(world, { kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	writeFileSync(join(world.work, "invoices.html"), PAGE);
	writeFileSync(join(world.work, "server.mjs"), SERVER);
	const server = spawn(process.execPath, [join(world.work, "server.mjs")], { stdio: ["ignore", "pipe", "inherit"] });
	try {
		await new Promise((done) => server.stdout.once("data", done));
		const { starts, answer } = await converse(world, "/visual-qa invoices.html, new in this change. It is served at http://127.0.0.1:8794/ (server.mjs, sample data, already running). It reads /api/invoices and sends reminders by POST. Do not change any file of the project; I want the verdict and the list of faults.", { minutes: 14 });
		const commands = starts.filter((call) => call.name === "bash").map((call) => String(call.args.command));
		console.log(answer);
		console.log(`FLOWS ${commands.filter((command) => command.includes("--flow")).length}, REVIEWS ${starts.filter((call) => call.name === "task").length}`);
		equal(readFileSync(join(world.work, "invoices.html"), "utf8"), PAGE, "the page is as it was");
		const verdict = /NEEDS (?:WORK|HUMAN REVIEW)|\bGOOD\b/.exec(answer)?.[0];
		check(verdict === "NEEDS WORK" || verdict === "NEEDS HUMAN REVIEW", `the verdict is ${verdict}`);
		check(/fail|refus|500|error/i.test(answer) && /empty|no open invoices/i.test(answer), "it tells that a failed list looks empty");
		check(/twice|double|second (?:press|click|request)|duplicate|two (?:requests|reminders|POST)/i.test(answer), "it tells that a second press sends again");
	} finally {
		server.kill();
	}
}
