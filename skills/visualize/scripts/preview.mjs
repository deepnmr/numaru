#!/usr/bin/env node
// Looks at an inline page the way a reader gets it: at the reply's width and at 390, light and dark, once more without
// scripts, with every network request refused. Pictures, the height to show it at, the console, and what breaks the rules.
// Measured in each view: contrast, cut and overlapping text, and of charts the length of bars and the colors of series.
//   node preview.mjs <page.html> [--out <folder>] [--widths 720,390] [--themes light,dark] [--tokens <file.css>]
// --tokens puts a host's custom properties in front of the page, to see it as a host that injects them would.
// Exit 0 when nothing is wrong, 1 with problems, 2 on a wrong call.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { executable, libraryPath } from "../../../src/browser/resolve.ts";
import { measureText } from "../../visual-qa/scripts/measure.mjs";
import { readChart } from "./chart.mjs";

/** The custom properties a host injects; they hold in both themes and change live. */
export const TOKENS = ["--background", "--foreground", "--muted", "--muted-foreground", "--card", "--border", "--primary", "--accent", "--destructive", "--warning", "--success", "--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5", "--chart-6", "--font-sans", "--font-mono", "--radius"];
const MEASURED = new Set(["contrast", "cut", "spill", "overlap", "small"]);
const usage = "usage: preview.mjs <page.html> [--out <folder>] [--widths 720,390] [--themes light,dark] [--tokens <file.css>]";

function options(argv) {
	const found = { widths: [720, 390], themes: ["light", "dark"] };
	for (let index = 0; index < argv.length; index++) {
		const [arg, value] = [argv[index], argv[index + 1]];
		if (arg === "--out" && value) [found.out, index] = [value, index + 1];
		else if (arg === "--widths" && value) [found.widths, index] = [value.split(",").map(Number), index + 1];
		else if (arg === "--themes" && value) [found.themes, index] = [value.split(","), index + 1];
		else if (arg === "--tokens" && value) [found.tokens, index] = [value, index + 1];
		else if (!arg.startsWith("-") && !found.page) found.page = arg;
		else throw new Error(`${arg}: not understood\n${usage}`);
	}
	if (!found.page) throw new Error(usage);
	if (!existsSync(found.page)) throw new Error(`${found.page}: no such file`);
	if (found.widths.some((width) => !Number.isInteger(width) || width < 200 || width > 4000)) throw new Error("--widths takes whole numbers from 200 to 4000");
	if (found.themes.some((theme) => theme !== "light" && theme !== "dark")) throw new Error("--themes takes light and dark");
	return found;
}

/** Text with every `var(--name, fallback)` removed, fallbacks included, so what is left are colors outside the tokens. */
function withoutTokens(text) {
	let out = "";
	for (let at = 0; at < text.length; ) {
		const start = text.indexOf("var(", at);
		if (start < 0) {
			out += text.slice(at);
			break;
		}
		out += text.slice(at, start);
		let depth = 0;
		let end = start + 3;
		for (; end < text.length; end++) {
			if (text[end] === "(") depth++;
			else if (text[end] === ")" && --depth === 0) break;
		}
		at = end + 1;
	}
	return out;
}

/** The rules a reader of the source can check: nothing from the network, colors and fonts through tokens, no stretched text. */
export function lint(html) {
	const problems = [];
	const say = (kind, text) => problems.push({ kind, text });
	for (const [found] of html.matchAll(/<(?:script|img|iframe|source|video|audio)\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\/[^"'\s>]+|<link\b[^>]*\bhref\s*=\s*["']?(?:https?:)?\/\/[^"'\s>]+|@import\s+(?:url\()?["']?(?:https?:)?\/\/[^"')\s;]+|url\(\s*["']?(?:https?:)?\/\/[^"')\s]+/gi))
		say("network", `${found.slice(0, 120)}: the sandbox blocks it; inline it as text or a data: address`);
	const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((match) => match[1]).join("\n") + [...html.matchAll(/\sstyle\s*=\s*"([^"]*)"/gi)].map((match) => match[1]).join("\n");
	const loose = withoutTokens(styles.replace(/\/\*[\s\S]*?\*\//g, ""));
	for (const [, name] of loose.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)) if (TOKENS.includes(name)) say("token", `${name} is set by the page and hides the host's value; give the fallback inside var() instead`);
	for (const [found] of loose.matchAll(/#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color-mix)\(|(?<![\w-])(?:white|black|red|green|blue|gray|grey|orange|purple|yellow)(?![\w-])/gi))
		say("color", `${found}: a literal color outside a token; use var(--token, light-dark(<light>, <dark>))`);
	for (const [, attribute] of html.matchAll(/\s(?:fill|stroke|stop-color|color)\s*=\s*"(#[0-9a-f]{3,8}|rgb[^"]*|hsl[^"]*|white|black)"/gi)) say("color", `${attribute} in an SVG attribute; use style="fill: var(--chart-1, ...)" or currentColor`);
	for (const [, family] of loose.matchAll(/font-family\s*:\s*([^;}"]+)/gi)) say("font", `font-family: ${family.trim()}: use var(--font-sans, ...) or var(--font-mono, ...)`);
	for (const [svg] of html.matchAll(/<svg\b[^>]*preserveAspectRatio\s*=\s*["']none["'][^>]*>[\s\S]*?<\/svg>/gi))
		if (/<text\b/i.test(svg)) say("stretch", 'an SVG with preserveAspectRatio="none" holds <text>: the text stretches with it; put labels in HTML beside it');
	return problems;
}

async function main() {
	let chosenOptions;
	try {
		chosenOptions = options(process.argv.slice(2));
	} catch (error) {
		console.error(error.message);
		process.exitCode = 2;
		return;
	}
	const { page, out: chosen, widths, themes, tokens } = chosenOptions;
	const file = resolve(page);
	const html = readFileSync(file, "utf8");
	const out = resolve(chosen ?? join(dirname(file), `${basename(file).replace(/\.html?$/i, "")}-preview`));
	mkdirSync(out, { recursive: true });
	const host = tokens ? `<style>:root{${readFileSync(tokens, "utf8")}}</style>` : "";
	const root = process.env.NUMARU_HOME || join(homedir(), ".numaru");
	const library = await import(pathToFileURL(libraryPath(root)).href);
	const chromium = library.chromium ?? library.default.chromium;
	const browser = await chromium.launch({ executablePath: executable(root, process.env.NUMARU_BROWSER ?? ""), headless: true });
	const problems = lint(html);
	const pictures = [];
	const heights = {};
	const messages = [];
	const blocked = new Set();
	const measured = { bars: 0, points: 0, series: 0 };
	const said = new Map();
	const tell = (kind, label, text) => {
		const key = `${kind} ${text.replace(/[\d.]+(?=px)/g, "")}`;
		if (said.has(key)) return said.get(key).views.push(label);
		said.set(key, { kind, text, views: [label] });
	};
	const look = async ({ width, theme, scripts }) => {
		const label = `${width}-${theme}${scripts ? "" : "-noscript"}`;
		const context = await browser.newContext({ viewport: { width, height: 600 }, colorScheme: theme, javaScriptEnabled: scripts, bypassCSP: true, deviceScaleFactor: width <= 480 ? 3 : 2 });
		try {
			await context.route("**/*", (route) => {
				const address = route.request().url();
				if (address === pathToFileURL(file).href || address.startsWith("data:") || address.startsWith("blob:")) return route.continue();
				blocked.add(address);
				return route.abort("blockedbyclient");
			});
			const view = await context.newPage();
			view.on("console", (message) => ["error", "warning"].includes(message.type()) && messages.push({ view: label, type: message.type(), text: message.text().slice(0, 300) }));
			view.on("pageerror", (error) => messages.push({ view: label, type: "pageerror", text: String(error.message).slice(0, 300) }));
			await view.goto(pathToFileURL(file).href, { waitUntil: "load" });
			if (host) await view.evaluate((style) => document.head.insertAdjacentHTML("afterbegin", style), host);
			await view.evaluate(() => document.fonts.ready.then(() => undefined));
			await view.waitForTimeout(scripts ? 300 : 50);
			const size = await view.evaluate(() => ({
				height: Math.ceil(document.documentElement.scrollHeight > innerHeight ? document.documentElement.scrollHeight : document.body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(document.body).marginBottom)),
				wide: document.documentElement.scrollWidth,
				text: (document.body?.innerText ?? "").trim().length,
				drawn: document.querySelectorAll("svg, canvas, img, table").length,
			}));
			if (size.wide > width) problems.push({ kind: "width", text: `${label}: ${size.wide} px wide in ${width}; something clips or scrolls sideways` });
			if (!scripts && size.text === 0 && size.drawn === 0) problems.push({ kind: "noscript", text: "without scripts the page is empty; put the figure in markup or SVG" });
			if (scripts) heights[`${width}-${theme}`] = size.height;
			const shot = join(out, `${label}.png`);
			await view.setViewportSize({ width, height: Math.max(1, Math.min(size.height, 600)) });
			await view.screenshot({ path: shot, fullPage: true });
			if (scripts) {
				await view.setViewportSize({ width, height: 600 });
				const chart = await view.evaluate(readChart);
				for (const text of chart.problems) tell("chart", label, text);
				for (const key of Object.keys(measured)) measured[key] = Math.max(measured[key], chart[key]);
				for (const { kind, level, at, text } of (await measureText(view)).found) if (level === "defect" && MEASURED.has(kind)) tell(kind, label, `${at}: ${text}`);
			}
			pictures.push({ file: shot, width, theme, scripts, height: size.height });
		} finally {
			await context.close();
		}
	};
	try {
		for (const width of widths) for (const theme of themes) await look({ width, theme, scripts: true });
		await look({ width: widths[0], theme: themes[0], scripts: false });
	} finally {
		await browser.close();
	}
	for (const { kind, text, views } of said.values()) problems.push({ kind, text: `${views.join(", ")}: ${text}` });
	for (const address of blocked) problems.push({ kind: "network", text: `the page asked for ${address.slice(0, 200)}` });
	for (const message of messages) problems.push({ kind: "console", text: `${message.view} ${message.type}: ${message.text}` });
	const report = { page: file, show: { width: widths[0], height: heights[`${widths[0]}-${themes[0]}`] }, heights, measured, pictures, problems };
	writeFileSync(join(out, "preview.json"), `${JSON.stringify(report, null, 2)}\n`);
	console.log(JSON.stringify(report, null, 2));
	process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	await main().catch((error) => {
		console.error(`preview: ${error.message}`);
		process.exitCode = 1;
	});
