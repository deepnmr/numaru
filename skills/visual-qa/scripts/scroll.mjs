#!/usr/bin/env node
// Checks a scene whose layers move with scrolling (parallax), in a real browser:
// the same place of the page gives the same picture going down and coming back, the layers move at different speeds,
// the hindmost one and those marked data-scroll-cover fill the stage at every stop, nothing scrolls sideways, nothing
// moves for people who asked for less motion, and the text that is visible at each stop is told from the pixels behind it.
//   node scroll.mjs <address or file.html> [--widths 390,720] [--stops 0,0.25,0.5,0.75,1] [--out <folder>]
// The page marks its stage with data-scroll-stage and each moving layer in it with data-scroll-layer.
// The contrast is a sample: the texts at these stops and widths, in the light theme. It is no audit of the whole page;
// textsNotSampled counts visible texts whose letters could not be told from their ground at all.
// Exit code 0: no defects. 1: defects. 2: called wrongly, or the page has no stage.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch } from "./browser.mjs";
import { ratio } from "./measure/contrast.mjs";
import { readPng } from "./visual-qa.mjs";

const usage = "usage: scroll.mjs <address or file.html> [--widths 390,720] [--stops 0,0.25,0.5,0.75,1] [--out <folder>]";
const HEIGHTS = { 390: 844, 720: 900 };
/** Half a pixel: below it two positions are the same to the eye and to rounding. */
const SAME = 0.5;
const HIDE = "*,*::before,*::after{-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important}svg text,svg text *{fill:transparent!important}";

export function options(argv) {
	const found = { widths: [390, 720], stops: [0, 0.25, 0.5, 0.75, 1] };
	for (let index = 0; index < argv.length; index++) {
		const [arg, value] = [argv[index], argv[index + 1]];
		if (!arg.startsWith("--")) {
			if (found.address) throw new Error(usage);
			found.address = /^(https?|file|data):/.test(arg) ? arg : existsSync(arg) ? pathToFileURL(resolve(arg)).href : undefined;
			if (!found.address) throw new Error(`${arg}: no such file, and no address`);
			continue;
		}
		if (value === undefined) throw new Error(usage);
		if (arg === "--widths") found.widths = value.split(",").map(Number);
		else if (arg === "--stops") found.stops = value.split(",").map(Number);
		else if (arg === "--out") found.out = value;
		else throw new Error(`${arg}: not understood\n${usage}`);
		index++;
	}
	if (!found.address) throw new Error(usage);
	if (found.widths.some((width) => !Number.isInteger(width) || width < 200 || width > 4000)) throw new Error("--widths takes whole numbers from 200 to 4000");
	if (found.stops.length < 2 || found.stops.some((stop) => !(stop >= 0 && stop <= 1))) throw new Error("--stops takes at least two numbers from 0 to 1");
	found.stops = [...new Set(found.stops)].toSorted((one, other) => one - other);
	return found;
}

/** Runs in the page: goes to a share of the scrolling way, lets the page draw, and reads where everything is. */
async function stopAt(share) {
	const way = Math.max(0, document.documentElement.scrollHeight - innerHeight);
	scrollTo({ top: Math.round(way * share), left: 0, behavior: "instant" });
	await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
	await new Promise((settled) => setTimeout(settled, 60));
	const box = (element) => {
		const { left, top, right, bottom } = element.getBoundingClientRect();
		return { left, top, right, bottom };
	};
	const stage = document.querySelector("[data-scroll-stage]");
	return {
		way,
		wide: document.documentElement.scrollWidth,
		stage: stage ? box(stage) : null,
		layers: [...document.querySelectorAll("[data-scroll-stage] [data-scroll-layer]")].map((layer, index) => ({ name: layer.dataset.scrollLayer || layer.id || `layer ${index + 1}`, cover: index === 0 || layer.hasAttribute("data-scroll-cover"), ...box(layer) })),
	};
}

/** Runs in the page: the texts that can be seen now, with their ink. */
function visibleTexts() {
	const texts = [];
	const brush = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
	// Computed colors come as rgb(), oklch(), color(srgb ...); painting one pixel turns each of them into red, green, blue, alpha.
	const inkOf = (color) => {
		brush.clearRect(0, 0, 1, 1);
		brush.fillStyle = "rgba(0, 0, 0, 0)";
		brush.fillStyle = color;
		brush.fillRect(0, 0, 1, 1);
		return [...brush.getImageData(0, 0, 1, 1).data];
	};
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const holder = node.parentElement;
		const words = node.nodeValue.trim();
		if (!words || !holder || holder.closest("script, style, [aria-hidden='true'], [data-measure-ok~='contrast']")) continue;
		const style = getComputedStyle(holder);
		const range = document.createRange();
		range.selectNodeContents(node);
		const box = range.getBoundingClientRect();
		if (style.visibility === "hidden" || box.width < 2 || box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) continue;
		texts.push({ words: words.slice(0, 40), ink: inkOf(style.color).slice(0, 3), alpha: inkOf(style.color)[3] / 255, size: parseFloat(style.fontSize), weight: Number(style.fontWeight) || 400, left: box.left, top: box.top, right: box.right, bottom: box.bottom });
	}
	return texts;
}

/** The contrast that four fifths of a text's letters reach at least, against the pixels drawn behind them. */
export function sampleContrast(text, shown, bare) {
	const ratios = [];
	const [left, right] = [Math.max(0, Math.floor(text.left)), Math.min(bare.width, Math.ceil(text.right))];
	const [top, bottom] = [Math.max(0, Math.floor(text.top)), Math.min(bare.height, Math.ceil(text.bottom))];
	for (let y = top; y < bottom; y++)
		for (let x = left; x < right; x++) {
			const at = (y * bare.width + x) * 4;
			const differs = Math.abs(shown.rgba[at] - bare.rgba[at]) + Math.abs(shown.rgba[at + 1] - bare.rgba[at + 1]) + Math.abs(shown.rgba[at + 2] - bare.rgba[at + 2]);
			if (differs < 6) continue;
			const ground = [bare.rgba[at], bare.rgba[at + 1], bare.rgba[at + 2]];
			ratios.push(ratio(ground.map((value, index) => value + (text.ink[index] - value) * text.alpha), ground));
		}
	if (ratios.length < 8) return undefined;
	return ratios.toSorted((one, other) => one - other)[Math.floor(ratios.length / 5)];
}

async function walk(browser, address, width, stops, { reduced, out }) {
	const context = await browser.newContext({ viewport: { width, height: HEIGHTS[width] ?? 900 }, colorScheme: "light", reducedMotion: reduced ? "reduce" : "no-preference" });
	try {
		const page = await context.newPage();
		await page.goto(address, { waitUntil: "load" });
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		const down = [];
		const weak = [];
		let [sampled, unsampled] = [0, 0];
		for (const stop of stops) {
			down.push(await page.evaluate(stopAt, stop));
			if (reduced) continue;
			const shoot = async () => readPng(await page.screenshot({ scale: "css", animations: "disabled" }));
			if (out) await page.screenshot({ path: join(out, `${width}-${String(stop).replace(".", "_")}.png`) });
			const texts = await page.evaluate(visibleTexts);
			const shown = await shoot();
			const cover = await page.addStyleTag({ content: HIDE });
			const bare = await shoot();
			await cover.evaluate((style) => style.remove());
			for (const text of texts) {
				const reached = sampleContrast(text, shown, bare);
				if (reached === undefined) {
					unsampled++;
					continue;
				}
				sampled++;
				const least = text.size >= 24 || (text.size >= 18.66 && text.weight >= 700) ? 3 : 4.5;
				if (reached < least) weak.push({ stop, words: text.words, reached: Math.round(reached * 100) / 100, least });
			}
		}
		const back = [];
		for (const stop of stops.toReversed()) back.unshift(await page.evaluate(stopAt, stop));
		const jumpTo = stops[Math.floor(stops.length / 2)];
		await page.evaluate(stopAt, stops[0]);
		const jump = { stop: jumpTo, at: stops.indexOf(jumpTo), seen: await page.evaluate(stopAt, jumpTo) };
		return { down, back, jump, weak, sampled, unsampled };
	} finally {
		await context.close();
	}
}

/** What is wrong at one width, from the positions going down, coming back and with less motion. */
export function judge(width, stops, moving, still) {
	const defects = [];
	const say = (kind, text) => defects.push({ kind, width, text });
	const first = moving.down[0];
	if (!first.stage || first.layers.length < 2) {
		say("no scene", "the page needs one element with data-scroll-stage and at least two with data-scroll-layer inside it");
		return defects;
	}
	if (first.way < 1) say("no way", "the page does not scroll, so nothing can be checked");
	if ([...moving.down, ...moving.back, ...still.down, ...(moving.jump ? [moving.jump.seen] : [])].some((seen) => !seen.stage || seen.layers.length !== first.layers.length)) {
		say("no scene", "the stage or the number of its layers changes while scrolling or with less motion; the same layers have to be there throughout");
		return defects;
	}
	// A sticky stage moves with the page once its stretch is over; what counts is where a layer is within its stage.
	const gone = (layer) => layer.right - layer.left === 0 && layer.bottom - layer.top === 0;
	const within = (seen, index) => ({ left: seen.layers[index].left - seen.stage.left, top: seen.layers[index].top - seen.stage.top });
	const far = (one, other) => Math.max(Math.abs(one.left - other.left), Math.abs(one.top - other.top));
	const travels = first.layers.map((_, index) => Math.round(far(within(first, index), within(moving.down.at(-1), index)) * 10) / 10);
	if (new Set(travels).size < 2) say("no depth", `all layers travel ${travels[0]}px; depth comes from different speeds`);
	for (const [at, stop] of stops.entries()) {
		const [here, again, calm] = [moving.down[at], moving.back[at], still.down[at]];
		if (here.wide > width) say("sideways", `at ${stop} the page is ${here.wide} wide and scrolls sideways`);
		for (const [index, layer] of here.layers.entries()) {
			const off = far(within(here, index), within(again, index));
			if (off > SAME) say("not reversible", `"${layer.name}" at ${stop}: ${Math.round(off * 100) / 100}px away from where it was on the way down. Compute the position from the scroll position alone, never by adding steps`);
			const stage = here.stage;
			if (layer.cover && (layer.left > stage.left + SAME || layer.top > stage.top + SAME || layer.right < stage.right - SAME || layer.bottom < stage.bottom - SAME)) say("uncovered", `"${layer.name}" at ${stop} leaves the stage bare at an edge; make the layer larger than the stage by its travel`);
			const hidden = still.down.every((seen) => gone(seen.layers[index]));
			const moved = hidden ? 0 : far(within(calm, index), within(still.down[0], index));
			if (moved > SAME) say("reduced motion", `"${layer.name}" at ${stop} still moves ${Math.round(moved * 100) / 100}px for people who asked for less motion; it has to stand still`);
		}
	}
	if (moving.jump)
		for (const [index, layer] of first.layers.entries()) {
			const off = far(within(moving.jump.seen, index), within(moving.down[moving.jump.at], index));
			if (off > SAME) say("not reversible", `"${layer.name}" after a jump to ${moving.jump.stop}: ${Math.round(off * 100) / 100}px away from where scrolling there step by step put it`);
		}
	for (const { stop, words, reached, least } of moving.weak) say("contrast sample", `"${words}" at ${stop}: ${reached} to 1 against the pixels behind it, below ${least}. Give the text a ground of its own or move it off the scene`);
	return defects;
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
	const out = chosen.out ? resolve(chosen.out) : undefined;
	if (out) mkdirSync(out, { recursive: true });
	const browser = await launch();
	try {
		const defects = [];
		const views = [];
		for (const width of chosen.widths) {
			const moving = await walk(browser, chosen.address, width, chosen.stops, { reduced: false, out });
			const still = await walk(browser, chosen.address, width, chosen.stops, { reduced: true });
			const found = judge(width, chosen.stops, moving, still);
			defects.push(...found);
			if (found.some((defect) => defect.kind === "no scene")) continue;
			views.push({ width, height: HEIGHTS[width] ?? 900, way: moving.down[0].way, layers: moving.down[0].layers.map((layer, index) => ({ name: layer.name, travel: Math.round(Math.abs(layer.top - moving.down[0].stage.top - (moving.down.at(-1).layers[index].top - moving.down.at(-1).stage.top)) * 10) / 10 })), textsSampled: moving.sampled, textsNotSampled: moving.unsampled });
		}
		const report = { stops: chosen.stops, views, defects, note: "The contrast is a sample of the texts visible at these stops and widths in the light theme, not a statement about the whole page." };
		if (out) writeFileSync(join(out, "scroll.json"), JSON.stringify(report, null, 2));
		console.log(JSON.stringify(report, null, 2));
		process.exitCode = defects.some((defect) => defect.kind === "no scene") ? 2 : defects.length > 0 ? 1 : 0;
	} finally {
		await browser.close();
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	main().catch((error) => {
		console.error(error.message);
		process.exitCode = 2;
	});
