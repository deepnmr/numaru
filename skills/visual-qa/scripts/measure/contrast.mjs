// Contrast from the pixels that were drawn: one picture with the text, one without. Where the two differ is the text, and
// the second picture shows what lies behind it, be it a color, a gradient, a photo or another element.
import { readPng } from "../visual-qa.mjs";

const HIDE = `*,*::before,*::after{-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important}
*::placeholder{-webkit-text-fill-color:transparent!important}svg text,svg text *{fill:transparent!important}[data-numaru-painted]{background-image:none!important}`;
const HIGHEST = 16_000;

const linear = Array.from({ length: 256 }, (_, value) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
const light = ([red, green, blue]) => 0.2126 * linear[Math.round(red)] + 0.7152 * linear[Math.round(green)] + 0.0722 * linear[Math.round(blue)];
export function ratio(one, other) {
	const [dark, bright] = [light(one), light(other)].toSorted((a, b) => a - b);
	return (bright + 0.05) / (dark + 0.05);
}
const over = (ink, ground, alpha) => ground.map((value, index) => value + (ink[index] - value) * alpha);
const near = (color) => color.map((value) => Math.round(value / 24)).join();
const hex = (color) => `#${color.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;

/** The ink as the reader sees it. In a faded box with a ground of its own, ink and ground fade together. */
function seen(ink, ground, { opacity, within }) {
	if (opacity >= 1 || !within) return over(ink, ground, ink[3] * opacity);
	const inside = over(ink, within.slice(0, 3), ink[3]);
	return ground.map((value, index) => Math.min(255, Math.max(0, value + opacity * (inside[index] - within[index]))));
}

const apart = (one, other) => Math.abs(one[0] - other[0]) + Math.abs(one[1] - other[1]) + Math.abs(one[2] - other[2]);

/**
 * The colors behind a text. `own` counts pixels near its ink, `other` those far beyond
 * it: they belong to something else that is painted there.
 */
function groundsOf(text, shown, bare) {
	const grounds = new Map();
	let [all, own, other] = [0, 0, 0];
	for (const line of text.lines) {
		const [left, right] = [Math.max(0, Math.floor(line.left)), Math.min(bare.width, Math.ceil(line.right))];
		const [top, bottom] = [Math.max(0, Math.floor(line.top)), Math.min(bare.height, Math.ceil(line.bottom))];
		for (let y = top; y < bottom; y++)
			for (let x = left; x < right; x++) {
				const at = (y * bare.width + x) * 4;
				const differs = Math.abs(shown.rgba[at] - bare.rgba[at]) + Math.abs(shown.rgba[at + 1] - bare.rgba[at + 1]) + Math.abs(shown.rgba[at + 2] - bare.rgba[at + 2]);
				if (differs < 6) continue;
				const color = bare.rgba.readUInt32BE(at) >>> 8;
				let ground = grounds.get(color);
				if (!ground) {
					const behind = [color >> 16, (color >> 8) & 255, color & 255];
					grounds.set(color, (ground = { color: behind, count: 0, inks: text.inks.map((ink) => seen(ink, behind, text)) }));
				}
				ground.count++;
				all++;
				const pixel = shown.rgba.subarray(at, at + 3);
				const reach = apart(ground.color, ground.inks[0] ?? pixel);
				if (text.inks.length !== 1 || apart(pixel, ground.inks[0]) < 0.6 * reach) own++;
				else if (apart(pixel, ground.color) > 1.3 * reach + 24) other++;
			}
	}
	return { all, own, other, grounds: [...grounds.values()] };
}

/** Scrolls to a text of which nothing was painted, and asks whether it is on top there. Then it has the color of its ground. */
async function onTop(page, { lines }) {
	return page.evaluate(([x, y]) => {
		scrollTo({ top: y - innerHeight / 2, left: 0, behavior: "instant" });
		const [hit] = document.elementsFromPoint(x - scrollX, y - scrollY);
		const point = { x: x - scrollX, y: y - scrollY };
		const holds = [...(hit?.childNodes ?? [])].some((node) => {
			if (node.nodeType !== Node.TEXT_NODE) return false;
			const range = document.createRange();
			range.selectNodeContents(node);
			return [...range.getClientRects()].some((box) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom);
		});
		scrollTo({ top: 0, left: 0, behavior: "instant" });
		return holds;
	}, [(lines[0].left + lines[0].right) / 2, (lines[0].top + lines[0].bottom) / 2]);
}

/**
 * Texts below 4.5 to 1, or 3 to 1 when they are large (24px, or 18.66px and bold). One finding for each pair of ink and
 * ground. A fifth of the letters may lie on a worse ground: the edge of
 * a photo, a line drawn through the text.
 */
export async function contrasts(page, texts) {
	const height = await page.evaluate(() => document.documentElement.scrollHeight);
	const width = await page.evaluate(() => innerWidth);
	const clip = { x: 0, y: 0, width, height: Math.min(HIGHEST, height) };
	const shoot = async () => readPng(await page.screenshot({ clip, fullPage: true, scale: "css", animations: "disabled" }));
	const shown = await shoot();
	const cover = await page.addStyleTag({ content: HIDE });
	const bare = await shoot();
	await cover.evaluate((style) => style.remove());

	const pairs = new Map();
	const painted = [];
	for (const [index, text] of texts.entries()) {
		const { all, own, other, grounds } = groundsOf(text, shown, bare);
		painted[index] = own > 3 && other < own;
		if (!text.letters || text.idle || text.accepted || text.inks.length === 0) continue;
		const least = text.size >= 24 || (text.size >= 18.66 && text.weight >= 700) ? 3 : 4.5;
		let measured;
		if (painted[index]) {
			const sorted = grounds.map(({ color, count, inks }) => ({ color, count, value: Math.max(...inks.map((ink) => ratio(ink, color))) })).toSorted((a, b) => a.value - b.value);
			let before = 0;
			measured = sorted.find(({ count }) => (before += count) >= all / 5);
		} else if (all > 3) continue;
		else {
			const { left, right, top, bottom } = text.lines[0];
			const [x, y] = [Math.floor((left + right) / 2), Math.floor((top + bottom) / 2)];
			if (x < 0 || y < 0 || x >= bare.width || y >= bare.height) continue;
			const at = (y * bare.width + x) * 4;
			const color = [...bare.rgba.subarray(at, at + 3)];
			const value = Math.max(...text.inks.map((ink) => ratio(seen(ink, color, text), color)));
			if (value > 1.1 || !(await onTop(page, text))) continue;
			measured = { color, value };
		}
		const value = Math.round(measured.value * 100) / 100;
		if (value >= least) continue;
		const ink = seen(text.inks[0], measured.color, text);
		const key = `${near(ink)} ${near(measured.color)} ${least}`;
		const pair = pairs.get(key);
		if (pair) pair.more++;
		else pairs.set(key, { at: text.at, ink: hex(ink), ground: hex(measured.color), varies: grounds.length > 32, value, least, own: text.own, more: 0 });
	}
	const found = [...pairs.values()].map(({ at, ink, ground, varies, value, least, own, more }) => ({
		kind: "contrast",
		level: "defect",
		at,
		text: `${value.toFixed(2)} to 1, needs ${least}: "${own.slice(0, 40)}", ${ink} on ${varies ? `a ground that changes, here ${ground}` : ground}${more ? `, and ${more} more texts` : ""}`,
	}));
	return { found, painted, cutAt: height > HIGHEST ? HIGHEST : undefined };
}
