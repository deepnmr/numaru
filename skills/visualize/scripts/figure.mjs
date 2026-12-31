#!/usr/bin/env node
// Draws a figure for a document or a deck: one HTML or SVG file, a canvas of fixed size, a PNG on this computer.
// Nothing is fetched; every request besides the file itself is refused and named.
//   node figure.mjs <figure.html|figure.svg> [--out <file.png>] [--size 960x640] [--scale 2] [--narrow 390x520]
// --narrow draws the same file a second time on a small canvas, for a phone or a narrow column. The file decides with a
// media query what stays there; the script only says when the result cannot be read.
// Exit 0 when nothing is wrong, 1 with problems, 2 on a wrong call.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "../../visual-qa/scripts/browser.mjs";

const usage = "usage: figure.mjs <figure.html|figure.svg> [--out <file.png>] [--size 960x640] [--scale 2] [--narrow 390x520]";
/** Letters below this many pixels of the canvas are lost once the picture sits in a page or on a slide. */
export const SMALLEST = { wide: 11, narrow: 12 };

function size(value) {
	const found = /^(\d+)x(\d+)$/.exec(value ?? "");
	const [width, height] = found ? [Number(found[1]), Number(found[2])] : [0, 0];
	if (width < 200 || width > 4000 || height < 100 || height > 4000) throw new Error(`${value}: a size is <width>x<height>, 200x100 to 4000x4000`);
	return { width, height };
}

export function options(argv) {
	const found = { size: size("960x640"), scale: 2 };
	for (let index = 0; index < argv.length; index++) {
		const [arg, value] = [argv[index], argv[index + 1]];
		if (!arg.startsWith("--")) {
			if (found.file) throw new Error(usage);
			found.file = arg;
			continue;
		}
		if (value === undefined) throw new Error(usage);
		if (arg === "--out") found.out = value;
		else if (arg === "--size") found.size = size(value);
		else if (arg === "--narrow") found.narrow = size(value);
		else if (arg === "--scale") found.scale = Number(value);
		else throw new Error(`${arg}: not understood\n${usage}`);
		index++;
	}
	if (!found.file) throw new Error(usage);
	if (!/\.(html?|svg)$/i.test(found.file) || !existsSync(found.file)) throw new Error(`${found.file}: no HTML or SVG file`);
	if (![1, 2, 3].includes(found.scale)) throw new Error("--scale takes 1, 2 or 3");
	if (found.out && !/\.png$/i.test(found.out)) throw new Error(`${found.out}: --out names a .png file`);
	return found;
}

/** Runs in the page: how far the drawing reaches, and each text with the size it has on the canvas. */
function readFigure() {
	const root = document.documentElement;
	const texts = [];
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const holder = node.parentElement;
		const words = node.nodeValue.trim();
		if (!words || !holder || holder.closest("script, style, title, desc, defs")) continue;
		const style = getComputedStyle(holder);
		const range = document.createRange();
		range.selectNodeContents(node);
		const box = range.getBoundingClientRect();
		if (style.visibility === "hidden" || box.width === 0 || box.height === 0) continue;
		// The stretch of an SVG's viewBox changes the size of its letters; the matrix to the screen knows by how much.
		const matrix = holder instanceof SVGGraphicsElement ? holder.getScreenCTM() : null;
		const stretch = matrix ? Math.hypot(matrix.b, matrix.d) : 1;
		texts.push({ words: words.slice(0, 40), px: Math.round(parseFloat(style.fontSize) * stretch * 10) / 10, left: box.left, top: box.top, right: box.right, bottom: box.bottom });
	}
	return { wide: Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0), high: Math.max(root.scrollHeight, document.body?.scrollHeight ?? 0), texts };
}

async function draw(browser, file, { width, height }, scale, out, kind) {
	const problems = [];
	const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: "light", reducedMotion: "reduce" });
	try {
		const address = pathToFileURL(file).href;
		await context.route("**/*", (route) => {
			const asked = route.request().url();
			if (asked === address || asked.startsWith("data:") || asked.startsWith("blob:")) return route.continue();
			problems.push({ kind: "network", text: `${asked.slice(0, 120)}: refused; put it into the file as text or a data: address` });
			return route.abort("blockedbyclient");
		});
		const page = await context.newPage();
		page.on("console", (message) => message.type() === "error" && !message.text().includes("ERR_BLOCKED_BY_CLIENT") && problems.push({ kind: "console", text: message.text().slice(0, 300) }));
		page.on("pageerror", (error) => problems.push({ kind: "console", text: String(error.message).slice(0, 300) }));
		await page.goto(address, { waitUntil: "load" });
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await page.waitForTimeout(150);
		const seen = await page.evaluate(readFigure);
		const label = `${kind} ${width}x${height}`;
		if (seen.wide > width || seen.high > height) problems.push({ kind: "canvas", text: `${label}: the drawing is ${seen.wide}x${seen.high}; what lies outside the canvas is cut` });
		for (const text of seen.texts) {
			if (text.right > width + 0.5 || text.bottom > height + 0.5 || text.left < -0.5 || text.top < -0.5) problems.push({ kind: "cut", text: `${label}: "${text.words}" reaches beyond the canvas` });
			else if (text.px < SMALLEST[kind]) problems.push({ kind: "small", text: `${label}: "${text.words}" is ${text.px}px; below ${SMALLEST[kind]}px it cannot be read. ${kind === "narrow" ? "Leave it out there or set it larger; do not shrink the wide figure" : "Set it larger or leave it out"}` });
		}
		if (seen.texts.length === 0 && (await page.evaluate(() => document.querySelectorAll("svg *, canvas, img, table").length)) === 0) problems.push({ kind: "empty", text: `${label}: nothing is drawn` });
		mkdirSync(dirname(out), { recursive: true });
		await page.screenshot({ path: out, clip: { x: 0, y: 0, width, height }, animations: "disabled" });
		return { picture: { file: out, kind, width, height, pixels: `${width * scale}x${height * scale}`, texts: seen.texts.length }, problems };
	} finally {
		await context.close();
	}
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
	const file = resolve(chosen.file);
	const out = resolve(chosen.out ?? file.replace(/\.(html?|svg)$/i, ".png"));
	const browser = await launch();
	try {
		const views = [await draw(browser, file, chosen.size, chosen.scale, out, "wide")];
		if (chosen.narrow) views.push(await draw(browser, file, chosen.narrow, chosen.scale, out.replace(/\.png$/i, "") + "-narrow.png", "narrow"));
		const pictures = views.map((view) => view.picture);
		const problems = views.flatMap((view) => view.problems);
		// A narrow figure that says as much as the wide one was not reduced to what matters; that is for the eyes, not a fault.
		const look = chosen.narrow && pictures[1].texts >= pictures[0].texts && pictures[0].texts > 6 ? [`the narrow figure keeps all ${pictures[0].texts} texts of the wide one; keep the title, the values that carry the finding and the source`] : [];
		const report = { pictures, problems, look };
		writeFileSync(out.replace(/\.png$/i, "") + ".json", JSON.stringify(report, null, 2));
		console.log(JSON.stringify(report, null, 2));
		process.exitCode = problems.length > 0 ? 1 : 0;
	} finally {
		await browser.close();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	main().catch((error) => {
		console.error(error.message);
		process.exitCode = 2;
	});
