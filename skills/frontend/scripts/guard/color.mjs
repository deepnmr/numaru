// Is a color an accent, a neutral, or can one not tell? What cannot be told is never reported.

const words = (text) => new Set(text.split(" "));
const HUES = words("red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose");
const MEANINGS = words("accent brand destructive danger error warning warn success info alert highlight positive negative critical attention tint");
const QUIET = words("slate gray grey zinc neutral stone black white transparent current currentcolor inherit initial unset border divider separator line hairline muted subtle input surface background bg card base outline");
const INKS = words("text fg foreground ink content label body");
const PLAIN_NAMES = words("black white gray grey silver gainsboro whitesmoke lightgray lightgrey darkgray darkgrey dimgray dimgrey slategray slategrey lightslategray darkslategray snow ivory linen transparent currentcolor inherit initial unset none");
const BRIGHT_NAMES = words("red orange yellow green blue purple violet indigo teal cyan magenta fuchsia pink gold lime navy crimson tomato coral royalblue dodgerblue deepskyblue steelblue seagreen limegreen orangered hotpink deeppink darkorange goldenrod turquoise orchid salmon maroon olive aqua rebeccapurple mediumpurple slateblue tan");

/** Splits at the separator, but not inside brackets or quotes. */
export function pieces(value, separator) {
	const found = [];
	let depth = 0;
	let quote = "";
	let from = 0;
	for (let at = 0; at <= value.length; at++) {
		const char = value[at];
		if (quote && char !== undefined) quote = char === quote ? "" : quote;
		else if (char === '"' || char === "'" || char === "`") quote = char;
		else if (char === "(" || char === "[" || char === "{") depth++;
		else if (char === ")" || char === "]" || char === "}") depth--;
		else if (at === value.length || (depth === 0 && (separator === "," ? char === "," : /\s/.test(char)))) {
			const piece = value.slice(from, at).trim();
			if (piece) found.push(piece);
			from = at + 1;
		}
	}
	return found;
}

const agree = (kinds) => (kinds.includes("accent") ? "accent" : kinds.length > 0 && kinds.every((kind) => kind === "neutral") ? "neutral" : "unknown");
const spread = (channels) => (Math.max(...channels) - Math.min(...channels) > 0.2 ? "accent" : "neutral");

/** What a name promises: --accent-soft, indigo-500, text-primary. */
function byName(name) {
	const parts = name.toLowerCase().split(/[-_/.\s]+/).filter(Boolean);
	const has = (set) => parts.some((part) => set.has(part));
	if (has(HUES) || has(MEANINGS)) return "accent";
	const calm = has(QUIET) || has(INKS);
	if (parts.includes("primary")) return calm ? "neutral" : "accent";
	return calm ? "neutral" : "unknown";
}

function byNumbers(kind, inside) {
	const parts = inside.split(/[\s,/]+/).filter(Boolean);
	const numbers = parts.map((part) => (part.endsWith("%") ? parseFloat(part) / 100 : parseFloat(part)));
	if (numbers.length < 3 || numbers.slice(0, 3).some(Number.isNaN)) return "unknown";
	const share = (index) => (parts[index].endsWith("%") ? numbers[index] : numbers[index] / 100);
	if (kind === "rgb") return spread([0, 1, 2].map((index) => (parts[index].endsWith("%") ? numbers[index] : numbers[index] / 255)));
	if (kind === "hsl") return (1 - Math.abs(2 * share(2) - 1)) * share(1) > 0.2 ? "accent" : "neutral";
	return numbers[1] > (kind === "oklch" ? 0.05 : 20) ? "accent" : "neutral";
}

/** `known` holds the values of custom properties in the files that were read; a value says more than a name. */
export function colorKind(text, known = new Map(), depth = 0) {
	const value = text.trim().toLowerCase().replace(/\s*!important$/, "");
	const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
	if (hex) {
		if (![3, 4, 6, 8].includes(hex.length)) return "unknown";
		const size = hex.length < 6 ? 1 : 2;
		return spread([0, 1, 2].map((index) => parseInt(hex.slice(index * size, (index + 1) * size).padStart(2, hex[index * size]), 16) / 255));
	}
	if (PLAIN_NAMES.has(value)) return "neutral";
	if (BRIGHT_NAMES.has(value)) return "accent";
	const call = /^([a-z-]+)\((.*)\)$/s.exec(value);
	if (!call) return "unknown";
	const [, name, inside] = call;
	if (name === "var") {
		const [property, ...fallback] = pieces(inside, ",");
		const told = depth < 8 ? (known.get(property) ?? []).map((item) => colorKind(item, known, depth + 1)) : [];
		const named = byName(property);
		// Themes give one name several values. A name for ink or lines is an accent only when all of them are.
		if (agree(told) !== "unknown") return named === "neutral" && told.some((kind) => kind !== "accent") ? "neutral" : agree(told);
		return named === "unknown" && fallback.length > 0 ? colorKind(fallback.join(","), known, depth + 1) : named;
	}
	if (name === "theme") return byName(inside.replace(/['"]/g, ""));
	if (name === "color-mix" || name === "light-dark")
		return agree(pieces(inside, ",").slice(name === "color-mix" ? 1 : 0).map((part) => colorKind(part.replace(/\s+[\d.]+%$/, ""), known, depth + 1)));
	const kind = { rgb: "rgb", rgba: "rgb", hsl: "hsl", hsla: "hsl", oklch: "oklch", lch: "lch" }[name];
	if (!kind) return "unknown";
	return inside.includes("var(") ? colorKind(/var\([^)]*\)/.exec(inside)[0], known, depth + 1) : byNumbers(kind, inside);
}

export const isColor = (token) => /^(#|(rgba?|hsla?|oklch|oklab|lch|lab|color-mix|light-dark|var|theme)\()/i.test(token) || PLAIN_NAMES.has(token.toLowerCase()) || BRIGHT_NAMES.has(token.toLowerCase());

/** An accent anywhere in a background, also inside a gradient. */
export function holdsAccent(value, known) {
	return pieces(value, ",").flatMap((part) => pieces(part, " ")).some((token) => {
		if (isColor(token)) return colorKind(token, known) === "accent";
		const inside = /^[a-z-]+-gradient\((.*)\)$/is.exec(token)?.[1];
		return inside !== undefined && holdsAccent(inside, known);
	});
}

/** The end of a utility class: indigo-500, primary/40, [#6366f1], (--accent). */
export function utilityKind(end, known = new Map()) {
	const bare = end.replace(/\/[\w.[\]%]+$/, "");
	const free = /^\[(?:color:)?(.+)\]$/.exec(bare)?.[1] ?? (/^\((--.+)\)$/.test(bare) ? `var${bare}` : undefined);
	if (free) return colorKind(free.replaceAll("_", " "), known);
	for (const property of [`--color-${bare}`, `--${bare}`]) if (known.has(property)) return colorKind(`var(${property})`, known);
	return byName(bare);
}
