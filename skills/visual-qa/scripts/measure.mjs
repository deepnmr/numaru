#!/usr/bin/env node
// Measures what a browser drew, for what neither the source nor a glance at a picture tells: contrast against the pixels
// behind the text, order of headings, sizes of type, cut and spilled text, the width of the page from phone to desktop,
// and whether a control keeps its box in every state.
//   node measure.mjs <address or file.html>... [--widths 390,1440] [--themes light,dark] [--reflow 320,375,768,1024,1440]
//                    [--wait <selector>] [--out <file.json>]
// `defects` have to be repaired, `look` wants a pair of eyes. An element with data-measure-ok="<kind> ..." is left alone.
// Exit code 0: no defects. 1: defects. 2: called wrongly, or a page could not be measured.
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "./browser.mjs";
import { collect } from "./measure/collect.mjs";
import { contrasts } from "./measure/contrast.mjs";
import { hiddenText, rest, widest } from "./measure/page.mjs";
import { stateBoxes } from "./measure/states.mjs";

const usage = "usage: measure.mjs <address or file.html>... [--widths 390,1440] [--themes light,dark] [--reflow 320,375,768,1024,1440] [--wait <selector>] [--out <file.json>]";
const LONG_WORD = "Donaudampfschifffahrtsgesellschaft".repeat(9);

function options(argv) {
	const found = { pages: [], widths: [390, 1440], themes: ["light", "dark"], reflow: [320, 375, 768, 1024, 1440] };
	const numbers = (value) => value.split(",").map(Number);
	for (let index = 0; index < argv.length; index++) {
		const [arg, value] = [argv[index], argv[index + 1]];
		if (!arg.startsWith("--")) {
			const address = /^(https?|file|data):/.test(arg) ? arg : existsSync(arg) ? pathToFileURL(resolve(arg)).href : undefined;
			if (!address) throw new Error(`${arg}: no such file, and no address`);
			found.pages.push({ name: arg, address });
			continue;
		}
		if (value === undefined) throw new Error(usage);
		if (arg === "--widths") found.widths = numbers(value);
		else if (arg === "--reflow") found.reflow = value === "none" ? [] : numbers(value);
		else if (arg === "--themes") found.themes = value.split(",");
		else if (arg === "--wait") found.wait = value;
		else if (arg === "--out") found.out = value;
		else throw new Error(`${arg}: not understood\n${usage}`);
		index++;
	}
	if (found.pages.length === 0) throw new Error(usage);
	if ([...found.widths, ...found.reflow].some((width) => !Number.isInteger(width) || width < 200 || width > 4000)) throw new Error("widths are whole numbers from 200 to 4000");
	if (found.themes.some((theme) => theme !== "light" && theme !== "dark")) throw new Error("--themes takes light and dark");
	return found;
}

/** Contrast and everything about the text, on a page that is open. The page has to be at its top. */
export async function measureText(page) {
	await page.evaluate(rest);
	const { texts, overlaps, found, notSeen } = await page.evaluate(collect);
	const { found: weak, painted, cutAt } = await contrasts(page, texts);
	const holders = new Set();
	for (const [one, other, holder] of overlaps)
		if (painted[one] && painted[other] && !holders.has(holder) && holders.add(holder)) found.push({ kind: "overlap", level: "defect", at: texts[one].at, text: `"${texts[one].own.slice(0, 40)}" and "${texts[other].own.slice(0, 40)}" lie on each other` });
	return { found: [...weak, ...found], texts: painted.filter(Boolean).length, notSeen, cutAt };
}

async function scrollThrough(page) {
	await page.evaluate(async () => {
		for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 40_000); y += innerHeight / 2) {
			scrollTo({ top: y, behavior: "instant" });
			await new Promise((done) => setTimeout(done, 40));
		}
		scrollTo({ top: 0, behavior: "instant" });
	});
	await page.waitForTimeout(700);
}

async function measurePage(browser, { address, name }, { widths, themes, reflow, wait }) {
	const findings = new Map();
	const add = (view, items) => {
		for (const { kind, level, at, text } of items) {
			const key = `${kind}|${at}|${text.replace(/[\d.]+/g, "")}`;
			const known = findings.get(key);
			if (known) known.views = [...new Set([...known.views, view])];
			else findings.set(key, { page: name, kind, level, at, text, views: [view] });
		}
	};
	const open = async (width, theme) => {
		const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, colorScheme: theme, hasTouch: width < 600, bypassCSP: true });
		const page = await context.newPage();
		const errors = [];
		page.on("pageerror", (error) => errors.push({ kind: "script", level: "defect", at: "page", text: error.message.slice(0, 300) }));
		const answer = await page.goto(address, { waitUntil: "load", timeout: 30_000 });
		if (answer && !answer.ok() && answer.status() !== 0) throw new Error(`${address}: status ${answer.status()}`);
		if (wait) await page.locator(wait).first().waitFor({ timeout: 15_000 });
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await page.waitForTimeout(100);
		return { page, errors, close: () => context.close() };
	};
	const seen = { texts: 0, controls: 0, controlsLeftOut: 0, notSeen: {} };
	for (const width of widths)
		for (const theme of themes) {
			const view = `${width}-${theme}`;
			const { page, errors, close } = await open(width, theme);
			try {
				const enough = ({ all, hidden }) => all >= 200 && hidden >= 150 && hidden / all > 0.3;
				const early = await page.evaluate(hiddenText);
				await scrollThrough(page);
				const late = await page.evaluate(hiddenText);
				const share = ({ all, hidden, first }) => `${Math.round((hidden / all) * 100)}% of the text cannot be seen, from "${first}" on`;
				if (enough(late)) add(view, [{ kind: "hidden", level: "defect", at: "page", text: `${share(late)}, also after scrolling through` }]);
				else if (enough(early)) add(view, [{ kind: "hidden", level: "look", at: "page", text: `${share(early)}, until one scrolls there. Without scripts, in print and in previews it stays away` }]);
				const text = await measureText(page);
				add(view, [...errors, ...text.found]);
				seen.texts = Math.max(seen.texts, text.texts);
				seen.notSeen = { ...text.notSeen, ...(text.cutAt ? { below: text.cutAt } : {}) };
				if (width === Math.max(...widths) && theme === themes[0]) {
					await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important}" });
					const states = await stateBoxes(page);
					add(view, states.found);
					Object.assign(seen, { controls: states.tried, controlsLeftOut: states.left });
				}
			} finally {
				await close();
			}
		}
	for (const width of [...new Set([...reflow, ...widths])].toSorted((a, b) => a - b)) {
		const { page, close } = await open(width, themes[0]);
		try {
			const wide = await page.evaluate(widest);
			if (wide) add(String(width), [{ kind: "page width", level: "defect", at: wide.name || "page", text: `at ${width} the page is ${wide.wide} wide and scrolls sideways` }]);
			else if (width === Math.min(...reflow)) {
				await page.evaluate((word) => {
					for (const element of document.body.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,td,dd,blockquote,figcaption")) if (element.lastChild?.nodeType === Node.TEXT_NODE && element.lastChild.data.trim()) element.lastChild.data += ` ${word}`;
				}, LONG_WORD);
				const stretched = await page.evaluate(widest);
				if (stretched) add(String(width), [{ kind: "long word", level: "look", at: stretched.name || "page", text: `a word of ${LONG_WORD.length} letters (an address, a file name) makes the page ${stretched.wide} wide at ${width}; overflow-wrap: anywhere breaks it` }]);
			}
		} finally {
			await close();
		}
	}
	return { findings: [...findings.values()], seen };
}

async function main() {
	let chosen;
	try {
		chosen = options(process.argv.slice(2));
	} catch (error) {
		console.error(error.message);
		process.exitCode = 2;
		return;
	}
	const browser = await launch();
	const all = [];
	const measured = [];
	const failed = [];
	try {
		for (const page of chosen.pages)
			try {
				const { findings, seen } = await measurePage(browser, page, chosen);
				all.push(...findings);
				measured.push({ page: page.name, ...seen });
			} catch (error) {
				failed.push({ page: page.name, reason: error.message.split("\n")[0].slice(0, 300) });
			}
	} finally {
		await browser.close();
	}
	const pick = (level) => all.filter((item) => item.level === level).map(({ level: _level, ...item }) => item);
	const report = { defects: pick("defect"), look: pick("look"), measured, failed };
	const text = JSON.stringify(report, null, 2);
	if (chosen.out) writeFileSync(chosen.out, `${text}\n`);
	console.log(text);
	process.exitCode = failed.length > 0 ? 2 : report.defects.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	await main().catch((error) => {
		console.error(`measure: ${error.message}`);
		process.exitCode = 2;
	});
