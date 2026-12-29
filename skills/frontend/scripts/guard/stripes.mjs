// Colored bars along one side of a box and accent outlines on rounded cards, in whichever way they are written.
import { colorKind, holdsAccent, isColor, pieces, utilityKind } from "./color.mjs";
import { covers, subject } from "./css.mjs";

const THICK = 2;
const THIN_BAR = 8;
const SIDES = ["top", "right", "bottom", "left"];
const SIDE_OF = { top: 0, right: 1, bottom: 2, left: 3, "block-start": 0, "inline-end": 1, "block-end": 2, "inline-start": 3 };
const FREE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "th", "td", "hr", "input", "select", "textarea"]);
const FREE_STATE = /:(focus-visible|invalid|user-invalid)\b|\[aria-invalid|\.(is-invalid|has-error|was-validated)\b/i;
export const isFree = (tag) => FREE_TAGS.has(tag.toLowerCase());

/** Pixels, or undefined for what is no length. */
function pixels(token) {
	const text = token.trim().toLowerCase();
	const named = { thin: 1, medium: 3, thick: 5 }[text];
	const found = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(text);
	return named ?? (found ? Number(found[1]) * (found[2]?.endsWith("em") ? 16 : 1) : undefined);
}
const four = (value) => {
	const [top, right = top, bottom = top, left = right] = pieces(value, " ");
	return [top, right, bottom, left];
};

function borders(declarations, known) {
	const sides = SIDES.map(() => ({ width: 0, kind: undefined, off: false }));
	let picture = "unknown";
	const whole = (value) => {
		const side = { width: 0, kind: undefined, off: false };
		for (const token of pieces(value, " ")) {
			if (/^(none|hidden)$/i.test(token)) side.off = true;
			else if (isColor(token)) side.kind = colorKind(token, known);
			else side.width = pixels(token) ?? side.width;
		}
		return side;
	};
	for (const { name, value } of declarations) {
		if (name === "border-image" || name === "border-image-source") picture = holdsAccent(value, known) ? "accent" : "neutral";
		else if (name === "border") sides.forEach((_, index) => (sides[index] = whole(value)));
		else if (name === "border-width") four(value).forEach((part, index) => (sides[index].width = pixels(part ?? "") ?? 0));
		else if (name === "border-color") four(value).forEach((part, index) => (sides[index].kind = colorKind(part ?? "", known)));
		else {
			const [, place, what] = /^border-(top|right|bottom|left|(?:block|inline)-(?:start|end))(?:-(width|color))?$/.exec(name) ?? [];
			if (!place) continue;
			const index = SIDE_OF[place];
			if (what === "width") sides[index].width = pixels(value) ?? 0;
			else if (what === "color") sides[index].kind = colorKind(value, known);
			else sides[index] = whole(value);
		}
	}
	return { sides: picture === "accent" ? sides.map((side) => (side.width > 0 ? { ...side, kind: "accent" } : side)) : sides, framed: picture !== "unknown" };
}

const isRounded = (declarations) => {
	const corners = new Map();
	for (const { name, value } of declarations) {
		if (!/^border-(.+-)?radius$/.test(name)) continue;
		if (name === "border-radius") corners.clear();
		corners.set(name, pieces(value.replaceAll("/", " "), " ").some((part) => (pixels(part.replace(/%$/, "")) ?? 1) > 0));
	}
	return [...corners.values()].includes(true);
};

/** One layer of an inset shadow: a stripe when it is moved to one side only, a ring when it is spread evenly. */
function insetShape(layer, known) {
	const tokens = pieces(layer, " ");
	if (!tokens.some((token) => token.toLowerCase() === "inset") || !tokens.some((token) => isColor(token) && colorKind(token, known) === "accent")) return undefined;
	const [x = 0, y = 0, blur = 0, grown = 0] = tokens.map(pixels).filter((size) => size !== undefined);
	if (blur !== 0) return undefined;
	if (x === 0 && y === 0) return grown >= THICK ? "ring" : undefined;
	return (x === 0 || y === 0) && Math.abs(x + y) >= THICK ? "stripe" : undefined;
}

/** A gradient that is an accent for a few pixels at one end and then stops hard. */
function hasBand(value, known) {
	const near = (place) => pixels(place ?? "");
	const far = (place) => pixels(/^calc\(\s*100%\s*-\s*([^)]+?)\s*\)$/i.exec(place ?? "")?.[1] ?? "");
	const narrow = (size) => size !== undefined && size > 0 && size <= THIN_BAR;
	return pieces(value, ",").flatMap((layer) => pieces(layer, " ")).some((token) => {
		const inside = /^linear-gradient\((.*)\)$/is.exec(token)?.[1];
		if (inside === undefined) return false;
		const stops = pieces(inside, ",").map((stop) => pieces(stop, " ")).filter(([color]) => isColor(color)).map(([color, ...places]) => ({ accent: colorKind(color, known) === "accent", places }));
		return stops.some(({ accent, places }, index) => {
			if (!accent) return false;
			const [end, next] = [near(places.at(-1)), near(stops[index + 1]?.places[0])];
			const [start, before] = [far(places[0]), far(stops[index - 1]?.places.at(-1))];
			return (narrow(end) && next !== undefined && next <= end) || (narrow(start) && before !== undefined && before <= start);
		});
	});
}

function isBar(declarations, known) {
	const last = new Map(declarations.map(({ name, value }) => [name, value]));
	if (!declarations.some(({ name, value }) => /^background(-color|-image)?$/.test(name) && holdsAccent(value, known))) return false;
	const thin = (name) => {
		const size = pixels(last.get(name) ?? "");
		return size !== undefined && size > 0 && size <= THIN_BAR;
	};
	const long = (name, one, other) => parseFloat(/^([\d.]+)%$/.exec(last.get(name) ?? "")?.[1] ?? "0") >= 50 || last.has("inset") || (last.has(one) && last.has(other));
	return (thin("width") && long("height", "top", "bottom")) || (thin("height") && long("width", "left", "right"));
}

/** The faults in one list of declarations, each with the declaration that shows it. */
export function inDeclarations(declarations, { rounded = () => false, known }) {
	const found = [];
	const at = (pattern) => declarations.find(({ name }) => pattern.test(name) && !name.endsWith("radius"))?.at;
	const { sides, framed } = borders(declarations, known);
	const loud = sides.map(({ width, kind, off }) => !off && width >= THICK && kind === "accent");
	const even = loud.every(Boolean) && sides.every(({ width }) => width === sides[0].width);
	const shadows = declarations.filter(({ name }) => name === "box-shadow").flatMap(({ value }) => pieces(value, ",").map((layer) => insetShape(layer, known)));
	if (loud.includes(true) && !even) found.push({ rule: "edge-stripe", at: at(/^border/) });
	else if (((even && !framed) || shadows.includes("ring")) && (isRounded(declarations) || rounded())) found.push({ rule: "accent-outline", at: at(even ? /^border/ : /^box-shadow$/) });
	if (shadows.includes("stripe")) found.push({ rule: "inset-shadow-stripe", at: at(/^box-shadow$/) });
	const tiled = declarations.some(({ name, value }) => name === "background-size" && /\d(px|r?em)\b/i.test(value));
	if (!tiled && declarations.some(({ name, value }) => /^background(-image)?$/.test(name) && hasBand(value, known))) found.push({ rule: "gradient-stripe", at: at(/^background/) });
	return found;
}

function utilities(classes) {
	const layers = { own: [], before: [], after: [] };
	for (const token of classes) {
		const parts = token.match(/(?:\[[^\]]*\]|\([^)]*\)|[^:[(])+/g) ?? [];
		const name = (parts.pop() ?? "").replace(/^!|!$/g, "");
		if (parts.some((variant) => /^(?:[\w-]+-)?(?:focus-visible|invalid|user-invalid|aria-invalid|aria-\[invalid.*\])$/.test(variant))) continue;
		layers[parts.includes("before") ? "before" : parts.includes("after") ? "after" : "own"].push(name);
	}
	return layers;
}

const STEPS = { px: 1, 0.5: 2, 1: 4, 1.5: 6, 2: 8 };
const freeSize = (text) => pixels(/^\[(.+)\]$/.exec(text ?? "")?.[1] ?? "");
export const isRound = (name) => /^rounded(-|$)/.test(name) && !/-(none|0|\[0(px)?\])$/.test(name);

/** The same faults written as utility classes. */
export function inClasses(classes, { rounded = () => false, known }) {
	const { own, before, after } = utilities(classes);
	const found = [];
	const thick = (pattern) => own.some((name) => {
		const size = pattern.exec(name)?.[1];
		return size !== undefined && (/^\d+$/.test(size) ? Number(size) : (freeSize(size) ?? 0)) >= THICK;
	});
	const accent = (pattern) => own.some((name) => {
		const end = pattern.exec(name)?.[1];
		return end !== undefined && !/^(\d+|solid|dashed|dotted|double|hidden|none|inset|offset-.*)$/.test(end) && freeSize(end) === undefined && utilityKind(end, known) === "accent";
	});
	if (thick(/^border-(?:[tlrbsexy]|bs|be)-(\d+|\[[^\]]+\])$/) && accent(/^border-(?:(?:[tlrbsexy]|bs|be)-)?(.+)$/)) found.push("edge-stripe");
	else if (((thick(/^border-(\d+|\[[^\]]+\])$/) && accent(/^border-(?!(?:[tlrbsexy]|bs|be)-)(.+)$/)) || (thick(/^ring-(\d+|\[[^\]]+\])$/) && accent(/^ring-(.+)$/))) && (own.some(isRound) || rounded())) found.push("accent-outline");
	if (own.some((name) => pieces((/^shadow-\[(.+)\]$/.exec(name)?.[1] ?? "").replaceAll("_", " "), ",").some((layer) => insetShape(layer, known) === "stripe"))) found.push("inset-shadow-stripe");
	const bar = (names) => {
		const thin = (axis) => names.some((name) => {
			const size = new RegExp(`^${axis}-(.+)$`).exec(name)?.[1];
			const wide = STEPS[size] ?? freeSize(size);
			return wide !== undefined && wide > 0 && wide <= THIN_BAR;
		});
		const long = (whole, pair) => names.some((name) => whole.includes(name) || name === "inset-0") || pair.every((name) => names.includes(name));
		return names.some((name) => name.startsWith("bg-") && utilityKind(name.slice(3), known) === "accent") && ((thin("w") && long(["h-full", "inset-y-0"], ["top-0", "bottom-0"])) || (thin("h") && long(["w-full", "inset-x-0"], ["left-0", "right-0"])));
	};
	if (bar(before) || bar(after)) found.push("pseudo-bar");
	return found;
}

const roundRule = (rule) => isRounded(rule.declarations) || rule.apply.some(isRound);

/** What has round corners in any of the files. */
export const roundParts = (rules) => rules.filter(roundRule).flatMap((rule) => rule.selectors.map(subject));

export function inRules(rules, round, known) {
	const found = [];
	for (const rule of rules)
		for (const selector of rule.selectors) {
			const about = subject(selector);
			if (FREE_STATE.test(selector) || isFree(about.tag)) continue;
			if (about.drawn) {
				if (isBar(rule.declarations, known)) found.push({ rule: "pseudo-bar", at: rule.declarations.find(({ name }) => name.startsWith("background")).at });
				continue;
			}
			const rounded = () => roundRule(rule) || round.some((general) => covers(general, about));
			found.push(...inDeclarations(rule.declarations, { rounded, known }), ...inClasses(rule.apply, { rounded, known }).map((name) => ({ rule: name, at: rule.applyAt })));
		}
	return found;
}
