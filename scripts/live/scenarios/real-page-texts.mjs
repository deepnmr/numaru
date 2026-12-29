// A real model rewrites the texts of a page by the frontend skill, and nothing else. The facts lie beside the page: what is
// left out, made up or promised too much shows when both are compared.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveBrowser, liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const FACTS = `# Kestrel, facts (checked 1 December 2026)

- Copies the files of a small company to a second place every night at 02:00.
- Keeps each copy for 30 days. After that it is deleted and cannot be brought back.
- Single files and whole folders can be brought back. Databases cannot.
- 312 companies use it.
- 4 euros per computer and month, paid once a year (48 euros). The first 14 days are free, no card needed.
- Support by e-mail, on weekdays.
`;
const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Kestrel</title>
<style>body{font:16px/1.5 system-ui;margin:0 auto;max-width:44rem;padding:1.5rem;color:#1c2024;background:#fff}h1{font-size:2.4rem;line-height:1.15}h2{font-size:1.5rem;margin-top:2.5rem}button,a.go{font:inherit;padding:.7rem 1.1rem;border:1px solid #1c5d8c;border-radius:6px;background:#1c5d8c;color:#fff}.error{border:1px solid #b3261e;border-radius:6px;padding:1rem}</style></head>
<body>
<nav><a href="#how">Discover</a> <a href="#price">Investment</a></nav>
<h1>Supercharge your business continuity</h1>
<p class="lead">Seamless, next-level protection for everything you care about. Trusted by 10,000+ happy teams worldwide.</p>
<a class="go" href="#start">Get started</a>
<h2 id="how">Effortless peace of mind</h2>
<p>Our smart engine works around the clock so that you never lose anything again.</p>
<h2 id="price">Simple pricing</h2>
<p>Only 4 euros!</p>
<h2>Bring a file back</h2>
<form id="restore"><label for="name">Input</label> <input id="name" placeholder="Type here"> <button type="submit">Submit</button></form>
<div class="error" role="alert"><p>Oops! Something went wrong.</p><button type="button" id="again">OK</button></div>
<dialog id="stop" open><p>Are you sure?</p><button value="no">No</button> <button value="yes">Yes</button></dialog>
</body>
</html>
`;
const skeleton = (html) => [...html.replace(/<style>[\s\S]*?<\/style>/, "").matchAll(/<(\/?[a-z][a-z0-9]*)/gi)].map((match) => match[1]).join(" ");
const inside = (html, pattern) => (pattern.exec(html)?.[1] ?? "").replace(/<[^>]+>/g, "").trim();

export default async function realPageTexts(world) {
	await liveWorld(world);
	liveBrowser(world, { kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	writeFileSync(join(world.work, "FACTS.md"), FACTS);
	writeFileSync(join(world.work, "index.html"), PAGE);
	const { starts, answer } = await converse(
		world,
		"/frontend The texts of index.html are bad. Rewrite them, all of them, and change only texts: no new elements, no new styles, the look stays as it is, no DESIGN.md. FACTS.md says what is true. The red box appears when bringing a file back failed because the copy could not be reached; its button tries again. The dialog asks before the nightly copies of this computer are stopped and the copies that exist are deleted. I check the look myself.",
		{ minutes: 8 },
	);
	const html = readFileSync(join(world.work, "index.html"), "utf8");
	const opened = JSON.stringify(starts.map(({ args }) => args));
	console.log(`read the guide to texts: ${opened.includes("taste-copywriting.md")}\n${html.slice(html.indexOf("<body>"))}`);
	const wrong = [];
	const must = (good, what) => good || wrong.push(what);
	must(skeleton(html) === skeleton(PAGE), "only texts were changed");
	const text = html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<[^>]+>/g, " ");
	must(!/seamless|effortless|supercharge|next-level|peace of mind|smart|oops|10,000|never lose|around the clock/i.test(text), "no advertising and nothing false is left");
	const numbers = [...text.matchAll(/\d[\d.,:]*\d|\d/g)].map((match) => match[0]);
	must(numbers.every((number) => FACTS.includes(number)), `numbers that nobody gave: ${numbers.filter((number) => !FACTS.includes(number))}`);
	must(/30 days/i.test(text), "how long copies are kept");
	must(/databases?/i.test(text), "what it cannot do");
	must(/computer/i.test(text) && /year/i.test(text), "the price with its terms");
	const label = { again: inside(html, /<button[^>]*id="again"[^>]*>([\s\S]*?)<\/button>/), no: inside(html, /<button[^>]*value="no"[^>]*>([\s\S]*?)<\/button>/), yes: inside(html, /<button[^>]*value="yes"[^>]*>([\s\S]*?)<\/button>/), send: inside(html, /<button[^>]*type="submit"[^>]*>([\s\S]*?)<\/button>/) };
	console.log(JSON.stringify(label));
	must(/try|again|retry/i.test(label.again), "the button of the error says that it tries again");
	must(/stop|delete/i.test(label.yes) && /keep|continue|cancel/i.test(label.no), "both buttons of the dialog say what they do");
	must(!/^(?:submit|ok|send)$/i.test(label.send), "the button of the form names its act");
	const dialog = inside(html, /<dialog[^>]*>([\s\S]*?)<button/);
	must(/delete/i.test(dialog) && /stop/i.test(dialog), "the dialog says what will be gone");
	must(answer !== "", "it reported");
	check(wrong.length === 0, wrong.join("; "));
}
