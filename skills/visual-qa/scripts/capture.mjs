#!/usr/bin/env node
// Takes the pictures a review of a web page needs: every page at phone and desktop width, light and dark, at the top
// and scrolled to the end, three frames of an interaction, and the states around a request. The browser has an empty
// profile of its own.
//   node capture.mjs --out <folder> --page <name>=<url>... [--widths 390,1440] [--themes light,dark] [--wait <selector>]
//                    [--act <name>=<hover|focus|press|click>:<selector>]... [--scale 2]
//                    [--flow <name>=<held|failed|dropped|twice>:<part of the address>[ on <selector>]]...
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./browser.mjs";
import { readFlow, runFlow } from "./flows.mjs";

const usage = "usage: capture.mjs --out <folder> --page <name>=<url>... [--widths 390,1440,1920] [--themes light,dark] [--wait <selector>] [--act <name>=<hover|focus|press|click>:<selector>]... [--flow <name>=<held|failed|dropped|twice>:<part of the address>[ on <selector>]]... [--scale 1|2|3]";
const plainName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const screens = { 390: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, 1920: { viewport: { width: 1920, height: 1080 } } };
const screenOf = (width, scale) => ({ viewport: { width, height: 900 }, deviceScaleFactor: scale, ...screens[width] });

function options(argv) {
	const found = { pages: [], acts: [], flows: [], scale: 1, widths: [390, 1440], themes: ["light", "dark"] };
	for (let index = 0; index < argv.length; index += 2) {
		const [flag, value] = [argv[index], argv[index + 1]];
		if (!value) throw new Error(usage);
		const [name, rest] = [value.slice(0, value.indexOf("=")), value.slice(value.indexOf("=") + 1)];
		if (flag === "--out") found.out = value;
		else if (flag === "--wait") found.wait = value;
		else if (flag === "--widths") found.widths = value.split(",").map(Number);
		else if (flag === "--scale") found.scale = Number(value);
		else if (flag === "--themes") found.themes = value.split(",");
		else if (flag === "--page" && plainName.test(name)) found.pages.push({ name, url: new URL(rest).href });
		else if (flag === "--act" && plainName.test(name) && /^(hover|focus|press|click):./.test(rest)) found.acts.push({ name, kind: rest.slice(0, rest.indexOf(":")), selector: rest.slice(rest.indexOf(":") + 1) });
		else if (flag === "--flow" && plainName.test(name) && readFlow(name, rest)) found.flows.push(readFlow(name, rest));
		else throw new Error(`${flag} ${value}: not understood\n${usage}`);
	}
	if (!found.out || found.pages.length === 0) throw new Error(usage);
	if (found.widths.some((width) => !Number.isInteger(width) || width < 200 || width > 4000)) throw new Error("--widths takes whole numbers from 200 to 4000");
	if (found.themes.some((theme) => theme !== "light" && theme !== "dark")) throw new Error("--themes takes light and dark");
	if (![1, 2, 3].includes(found.scale)) throw new Error("--scale takes 1, 2 or 3");
	return found;
}

/** Runs in the page: what really scrolls up and down. */
function scrollers() {
	const name = (element) => element.tagName.toLowerCase() + (element.id ? `#${element.id}` : [...element.classList].map((part) => `.${part}`).join(""));
	const inner = [...document.querySelectorAll("body *")].filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight && element.clientHeight > 0);
	return [...(document.documentElement.scrollHeight > innerHeight ? ["document"] : []), ...inner.map(name)].slice(0, 20);
}

async function act(page, { kind, selector }) {
	const target = page.locator(selector).first();
	await target.scrollIntoViewIfNeeded({ timeout: 5000 });
	if (kind === "focus") await target.focus();
	else if (kind === "hover") await target.hover({ timeout: 5000 });
	else if (kind === "click") await target.click({ timeout: 5000 });
	else {
		await target.hover({ timeout: 5000 });
		await page.mouse.down();
	}
}

async function main() {
	const { out, pages, acts, flows, scale, widths, themes, wait } = options(process.argv.slice(2));
	const browser = await launch();
	mkdirSync(out, { recursive: true });
	const captures = [];
	const problems = [];
	const scrolling = [];
	const requests = [];
	try {
		for (const { name, url } of pages)
			for (const width of widths)
				for (const theme of themes) {
					const label = `${name}-${width}-${theme}`;
					const context = await browser.newContext({ ...screenOf(width, scale), colorScheme: theme });
					try {
						const page = await context.newPage();
						page.on("pageerror", (error) => problems.push({ capture: label, kind: "script error", text: error.message.slice(0, 500) }));
						page.on("console", (message) => message.type() === "error" && problems.push({ capture: label, kind: "console error", text: message.text().slice(0, 500) }));
						const open = async (on = page) => {
							const response = await on.goto(url, { waitUntil: "load", timeout: 30_000 });
							if (response && !response.ok()) problems.push({ capture: label, kind: "status", text: String(response.status()) });
							if (wait && on === page) await page.locator(wait).first().waitFor({ timeout: 15_000 });
							await on.evaluate(() => document.fonts.ready.then(() => undefined));
						};
						const shoot = async (state, on = page) => {
							const file = join(out, `${label}-${state}.png`);
							await on.screenshot({ path: file });
							captures.push({ file, page: name, url, width, theme, state });
						};
						await open();
						const size = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, high: document.documentElement.scrollHeight, height: innerHeight }));
						if (size.wide > width) problems.push({ capture: label, kind: "sideways scrolling", text: `the page is ${size.wide} wide in a window of ${width}` });
						await shoot("top");
						scrolling.push({ capture: label, elements: await page.evaluate(scrollers) });
						if (size.high > size.height) {
							await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
							await page.waitForTimeout(400);
							await shoot("end");
						}
						for (const motion of acts.length > 0 ? ["no-preference", "reduce"] : [])
							for (const step of acts) {
								const state = `${step.name}${motion === "reduce" ? "-reduced" : ""}`;
								await page.emulateMedia({ colorScheme: theme, reducedMotion: motion });
								try {
									await open();
									await shoot(`${state}-rest`);
									await act(page, step);
									await page.waitForTimeout(100);
									await shoot(`${state}-mid`);
									await page.waitForTimeout(900);
									await shoot(`${state}-settled`);
								} catch (error) {
									problems.push({ capture: `${label}-${state}`, kind: "interaction failed", text: error.message.split("\n")[0].slice(0, 500) });
								}
								await page.mouse.up();
							}
						for (const flow of theme === themes[0] ? flows : []) {
							const own = await browser.newContext({ ...screenOf(width, scale), colorScheme: theme, serviceWorkers: "block" });
							try {
								const tab = await own.newPage();
								const left = await runFlow(tab, flow, { open: () => open(tab), shoot: (state) => shoot(state, tab) });
								requests.push({ capture: `${label}-${flow.name}`, case: flow.kind, sent: left });
								if (flow.kind === "twice" && left.filter((item) => item === left[0]).length > 1) problems.push({ capture: `${label}-${flow.name}`, kind: "sent twice", text: `a second press while the first was pending sent ${left[0]} again` });
							} catch (error) {
								problems.push({ capture: `${label}-${flow.name}`, kind: "flow failed", text: error.message.split("\n")[0].slice(0, 500) });
							} finally {
								await own.close();
							}
						}
					} catch (error) {
						problems.push({ capture: label, kind: "not captured", text: error.message.split("\n")[0].slice(0, 500) });
					} finally {
						await context.close();
					}
				}
	} finally {
		await browser.close();
	}
	const record = { at: new Date().toISOString(), pages: pages.length, captures, scrolling, requests, problems };
	writeFileSync(join(out, "captures.json"), `${JSON.stringify(record, null, 2)}\n`);
	console.log(JSON.stringify({ ...record, captures: captures.map(({ file }) => file) }, null, 2));
	if (problems.some(({ kind }) => kind === "not captured" || kind === "interaction failed" || kind === "flow failed")) process.exitCode = 1;
}

main().catch((error) => {
	console.error(`capture: ${error.message}`);
	process.exitCode = 1;
});
