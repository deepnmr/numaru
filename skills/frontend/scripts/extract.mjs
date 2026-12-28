#!/usr/bin/env node
// Reads from a running page what the browser really draws: the values in use and how often, fonts, motion, files, the
// large areas, and what changes on hover, focus and press. The browser has an empty profile of its own.
//   node extract.mjs --url <url> --out <folder> [--widths 390,1440,1920] [--theme light|dark] [--wait <selector>] [--state <selector>]...
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { executable, libraryPath } from "../../../src/browser/resolve.ts";

const usage = "usage: extract.mjs --url <url> --out <folder> [--widths 390,1440,1920] [--theme light|dark] [--wait <selector>] [--state <selector>]...";
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const styles = ["color", "backgroundColor", "backgroundImage", "borderColor", "borderWidth", "boxShadow", "opacity", "transform", "filter", "outline", "textDecorationLine"];

function options(argv) {
	const found = { widths: [390, 1440, 1920], theme: "light", states: [] };
	for (let index = 0; index < argv.length; index += 2) {
		const [flag, value] = [argv[index], argv[index + 1]];
		if (!value) throw new Error(usage);
		if (flag === "--url") found.url = new URL(value).href;
		else if (flag === "--out") found.out = value;
		else if (flag === "--wait") found.wait = value;
		else if (flag === "--state") found.states.push(value);
		else if (flag === "--theme" && /^(light|dark)$/.test(value)) found.theme = value;
		else if (flag === "--widths") found.widths = value.split(",").map(Number);
		else throw new Error(`${flag} ${value}: not understood\n${usage}`);
	}
	if (!found.url || !found.out) throw new Error(usage);
	if (found.widths.some((width) => !Number.isInteger(width) || width < 200 || width > 4000)) throw new Error("--widths takes whole numbers from 200 to 4000");
	return found;
}

/** Runs in the page. */
function sweep() {
	const counts = {};
	const count = (kind, value) => {
		counts[kind] ??= new Map();
		counts[kind].set(value, (counts[kind].get(value) ?? 0) + 1);
	};
	const files = new Map();
	const file = (kind, address) => address && !address.startsWith("data:") && files.set(address, kind);
	const areas = [];
	let drawings = 0;
	const visit = (element, depth) => {
		const style = getComputedStyle(element);
		const box = element.getBoundingClientRect();
		if (style.display === "none" || style.visibility === "hidden") return;
		if (element instanceof SVGElement) {
			drawings++;
			return;
		}
		const ownText = [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== "");
		if (ownText) {
			count("text color", style.color);
			count("type", `${style.fontSize} / ${style.lineHeight}, ${style.fontWeight}, ${style.letterSpacing}, ${style.fontFamily}`);
		}
		if (style.backgroundColor !== "rgba(0, 0, 0, 0)") count("background", style.backgroundColor);
		if (style.backgroundImage !== "none") {
			for (const [, address] of style.backgroundImage.matchAll(/url\("([^"]+)"\)/g)) file("background", address);
			if (style.backgroundImage.includes("gradient")) count("gradient", style.backgroundImage);
		}
		for (const side of ["Top", "Right", "Bottom", "Left"]) if (style[`border${side}Style`] !== "none" && style[`border${side}Width`] !== "0px") count("border", `${style[`border${side}Width`]} ${style[`border${side}Color`]}`);
		if (style.borderRadius !== "0px") count("corner", style.borderRadius);
		if (style.boxShadow !== "none") count("shadow", style.boxShadow);
		if (style.backdropFilter && style.backdropFilter !== "none") count("backdrop", style.backdropFilter);
		if (style.gap !== "normal") count("gap", style.gap);
		if (style.padding !== "0px") count("padding", style.padding);
		if (style.margin !== "0px") count("margin", style.margin);
		if (style.transitionDuration.split(", ").some((time) => time !== "0s")) count("transition", `${style.transitionProperty} | ${style.transitionDuration} | ${style.transitionTimingFunction} | ${style.transitionDelay}`);
		if (style.animationName !== "none") count("animation", `${style.animationName} ${style.animationDuration} ${style.animationTimingFunction} ${style.animationIterationCount}`);
		if (element instanceof HTMLImageElement) file("image", element.currentSrc);
		if (element instanceof HTMLVideoElement) file("video", element.currentSrc);
		if (depth <= 5 && box.width >= innerWidth / 5 && box.height >= 40 && areas.length < 150)
			areas.push({ depth, tag: element.tagName.toLowerCase(), id: element.id || undefined, role: element.getAttribute("role") ?? undefined, x: Math.round(box.x), y: Math.round(box.y + scrollY), width: Math.round(box.width), height: Math.round(box.height), display: style.display, columns: style.display.includes("grid") ? style.gridTemplateColumns : undefined, position: style.position === "static" ? undefined : style.position, scrolls: /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight ? true : undefined });
		for (const child of element.children) visit(child, depth + 1);
	};
	visit(document.body, 0);

	const variables = {};
	const keyframes = {};
	const breakpoints = new Set();
	let closedSheets = 0;
	const read = (rules) => {
		for (const rule of rules) {
			if (rule instanceof CSSKeyframesRule) keyframes[rule.name] = rule.cssText.slice(0, 2000);
			else if (rule instanceof CSSMediaRule) breakpoints.add(rule.conditionText);
			if (rule instanceof CSSStyleRule && /(^|,)\s*(:root|html)\s*(,|$)/.test(rule.selectorText)) for (const name of rule.style) if (name.startsWith("--")) variables[name] = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
			if (rule.cssRules && !(rule instanceof CSSKeyframesRule)) read(rule.cssRules);
		}
	};
	for (const sheet of document.styleSheets) {
		try {
			read(sheet.cssRules);
		} catch {
			closedSheets++;
		}
	}
	return {
		title: document.title,
		page: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
		values: Object.fromEntries(Object.entries(counts).map(([kind, found]) => [kind, [...found].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([value, times]) => ({ value, times }))])),
		variables,
		fonts: [...new Set([...document.fonts].filter((font) => font.status === "loaded").map((font) => `${font.family} ${font.weight} ${font.style}`))],
		keyframes,
		breakpoints: [...breakpoints],
		closedSheets,
		files: [...files].map(([address, kind]) => ({ kind, address })),
		drawings,
		areas,
	};
}

/** Runs in the page: one control of each look, as marks that a locator finds. */
function markControls() {
	const seen = new Set();
	for (const element of document.querySelectorAll("button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=menuitem], [role=switch]")) {
		const box = element.getBoundingClientRect();
		const style = getComputedStyle(element);
		const look = [element.tagName, style.color, style.backgroundColor, style.borderRadius, style.fontSize, style.padding].join();
		if (box.width === 0 || box.height === 0 || seen.has(look) || seen.size >= 12) continue;
		element.setAttribute("data-numaru-control", String(seen.size));
		seen.add(look);
	}
	return seen.size;
}

async function statesOf(page, target, name) {
	const look = () => target.evaluate((element, names) => Object.fromEntries(names.map((key) => [key, getComputedStyle(element)[key]])), styles);
	const settle = () => page.waitForTimeout(450);
	const changes = (from, to) => Object.fromEntries(Object.entries(to).filter(([key, value]) => from[key] !== value));
	await target.scrollIntoViewIfNeeded({ timeout: 3000 });
	await page.mouse.move(0, 0);
	await settle();
	const rest = await look();
	const found = { control: name, text: (await target.innerText().catch(() => "")).trim().slice(0, 60), rest };
	await target.hover({ timeout: 3000 });
	await settle();
	found.hover = changes(rest, await look());
	await page.mouse.down();
	await settle();
	found.press = changes(rest, await look());
	// Let go somewhere else, so that nothing is clicked.
	await page.mouse.move(0, 0);
	await page.mouse.up();
	await page.keyboard.press("Tab");
	await target.focus();
	await settle();
	found.focus = changes(rest, await look());
	await target.evaluate((element) => element.blur());
	return found;
}

async function main() {
	const { url, out, widths, theme, wait, states } = options(process.argv.slice(2));
	const root = process.env.NUMARU_HOME || join(homedir(), ".numaru");
	const library = await import(pathToFileURL(libraryPath(root)).href);
	const chromium = library.chromium ?? library.default.chromium;
	const browser = await chromium.launch({ executablePath: executable(root, process.env.NUMARU_BROWSER ?? ""), headless: true });
	mkdirSync(out, { recursive: true });
	const record = { url, at: new Date().toISOString(), theme, widths: {}, states: [], problems: [] };
	try {
		for (const width of widths) {
			const context = await browser.newContext({ ...(width === 390 ? phone : { viewport: { width, height: width === 1920 ? 1080 : 900 } }), colorScheme: theme });
			try {
				const page = await context.newPage();
				const response = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
				if (response && !response.ok()) throw new Error(`status ${response.status()}`);
				if (wait) await page.locator(wait).first().waitFor({ timeout: 15_000 });
				await page.evaluate(() => document.fonts.ready.then(() => undefined));
				// Pictures and sections that only load when one gets there.
				await page.evaluate(async () => {
					for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 30_000); y += innerHeight) {
						scrollTo(0, y);
						await new Promise((done) => setTimeout(done, 120));
					}
					scrollTo(0, 0);
				});
				record.widths[width] = await page.evaluate(sweep);
				await page.screenshot({ path: join(out, `model-${width}.png`), fullPage: true });
				if (width !== Math.max(...widths)) continue;
				const targets = states.length > 0 ? states.map((selector) => [selector, page.locator(selector).first()]) : Array.from({ length: await page.evaluate(markControls) }, (_, index) => [`control ${index + 1}`, page.locator(`[data-numaru-control="${index}"]`)]);
				for (const [name, target] of targets) {
					try {
						record.states.push(await statesOf(page, target, name));
					} catch (error) {
						record.problems.push(`${name}: ${error.message.split("\n")[0].slice(0, 300)}`);
					}
				}
			} catch (error) {
				record.problems.push(`${width}: ${error.message.split("\n")[0].slice(0, 300)}`);
			} finally {
				await context.close();
			}
		}
	} finally {
		await browser.close();
	}
	const file = join(out, "extract.json");
	writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
	const summary = Object.entries(record.widths).map(([width, found]) => ({ width: Number(width), page: found.page, kinds: Object.fromEntries(Object.entries(found.values).map(([kind, values]) => [kind, values.length])), variables: Object.keys(found.variables).length, keyframes: Object.keys(found.keyframes), closedSheets: found.closedSheets, files: found.files.length }));
	console.log(JSON.stringify({ file, pictures: Object.keys(record.widths).map((width) => join(out, `model-${width}.png`)), summary, states: record.states.length, problems: record.problems }, null, 2));
	if (Object.keys(record.widths).length < widths.length) process.exitCode = 1;
}

main().catch((error) => {
	console.error(`extract: ${error.message}`);
	process.exitCode = 1;
});
