#!/usr/bin/env node
// Finds in the source what gives a generated page away, before anybody looks at pictures:
//   node draft-guard.mjs [--json] <file or folder>...
// Reads CSS, SCSS, Less, HTML, JSX, TSX, Vue, Svelte, Astro and scripts, with utility classes, inline styles and CSS in scripts.
// Exit code 0: nothing found. 1: something found. 2: called wrongly, or there was nothing to read.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pieces } from "./guard/color.mjs";
import { classesOf, inCopy } from "./guard/copy.mjs";
import { readCss } from "./guard/css.mjs";
import { readMarkup } from "./guard/markup.mjs";
import { inClasses, inDeclarations, inRules, isFree, isRound, roundParts } from "./guard/stripes.mjs";

const REPAIR = {
	"edge-stripe": "a colored line on one side of a box. Use a tint of the ground, the ink of the heading, a sign, or space",
	"pseudo-bar": "a colored bar drawn with ::before or ::after along one side. Same repair as for a line",
	"inset-shadow-stripe": "a colored bar made with an inset shadow. Same repair as for a line",
	"gradient-stripe": "a colored band made with a gradient that stops hard. Same repair as for a line",
	"accent-outline": "an accent outline on a rounded card. Show the choice with a tint and a check mark; the ring belongs to the keyboard focus",
	"promo-copy": "advertising in the interface. Say what the thing is or does",
	"emoji-icon": "an emoji as a symbol. Take an icon from the project's set, or none",
	"decorative-badge": "a badge without a state behind it. Remove it, or show a value that can change",
	"vanity-stat": "a figure in the form of an advertisement. Give the measured number with unit and period, or remove it",
};
const READ = /\.(css|scss|less|pcss|postcss|html?|[cm]?[jt]sx?|vue|svelte|astro)$/i;
const SHEET = /\.(css|scss|less|pcss|postcss)$/i;
const LEFT_OUT = new Set(["node_modules", ".git", "dist", "build", "out", ".next", ".nuxt", ".svelte-kit", ".astro", ".turbo", ".cache", "coverage", "vendor", ".vercel", ".output"]);
const MOST = 1_000_000;

function filesIn(target) {
	const readable = (path, size) => READ.test(path) && !/\.min\.\w+$|\.d\.[cm]?ts$/i.test(path) && size <= MOST;
	const start = statSync(target);
	if (!start.isDirectory()) return readable(target, start.size) ? [target] : [];
	const found = [];
	const walk = (folder) => {
		let entries = [];
		try {
			entries = readdirSync(folder, { withFileTypes: true });
		} catch (error) {
			process.stderr.write(`draft-guard: left out ${folder}: ${error.code}\n`);
		}
		for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
			const path = join(folder, entry.name);
			if (entry.isDirectory() && !LEFT_OUT.has(entry.name)) walk(path);
			else if (entry.isFile() && readable(path, statSync(path).size)) found.push(path);
		}
	};
	walk(target);
	return found;
}

/** The alternatives of a style object: `{ borderLeft: on ? "4px solid red" : 0 }` is looked at once for each value. */
function styleObjects(text, at) {
	const entries = pieces(text.trim().replace(/^\{|\}$/g, ""), ",").flatMap((part) => {
		const [, key, value] = /^["']?([\w-]+)["']?\s*:\s*(.+)$/s.exec(part) ?? [];
		if (!key) return [];
		const values = [...value.matchAll(/(["'`])(.*?)\1/gs)].map((found) => found[2]);
		return [{ name: key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`), values: values.length > 0 ? values : [value] }];
	});
	const most = Math.max(1, ...entries.map(({ values }) => values.length));
	return Array.from({ length: most }, (_, index) => entries.map(({ name, values }) => ({ name, value: values[Math.min(index, values.length - 1)], at })));
}

function read(path) {
	const text = readFileSync(path, "utf8");
	if (SHEET.test(path)) return { path, text, rules: readCss(text, { slashes: !/\.css$/i.test(path) }), sheets: [text], markup: undefined };
	const kind = /\.html?$/i.test(path) ? "html" : /\.(vue|svelte|astro)$/i.test(path) ? "sfc" : /\.[cm]?ts$/i.test(path) ? "script" : "jsx";
	const markup = readMarkup(text, kind);
	const rules = markup.sheets.flatMap(({ css, at, bare }) => (bare ? readCss(`&{${css}}`, { offset: at - 2, slashes: true }) : readCss(css, { offset: at, slashes: true })));
	return { path, text, rules, sheets: markup.sheets.map(({ css }) => css), markup };
}

function inMarkup({ elements, strings }, known) {
	const found = [];
	for (const element of elements) {
		if (isFree(element.tag)) continue;
		const classes = classesOf(element);
		const at = element.attributes.find(({ name }) => /class|^tw$/i.test(name))?.at;
		found.push(...inClasses(classes, { known }).map((rule) => ({ rule, at })));
		const rounded = () => classes.some((name) => isRound(name.replace(/^.*:/, "")));
		for (const style of element.attributes.filter(({ name, text }) => /^(:|v-bind:)?style$/.test(name) && text)) {
			const lists = style.text.trim().startsWith("{") ? styleObjects(style.text, style.at) : [(readCss(`&{${style.text}}`)[0]?.declarations ?? []).map((item) => ({ ...item, at: style.at }))];
			for (const declarations of lists) found.push(...inDeclarations(declarations, { rounded, known }));
		}
	}
	for (const { text, at } of strings) if (/(?:^|\s)(?:[\w-]+:)*(?:rounded|border-|ring-|shadow-\[|before:|after:)/.test(text)) found.push(...inClasses(text.split(/\s+/).filter(Boolean), { known }).map((rule) => ({ rule, at })));
	return found;
}

export function guard(paths) {
	const files = paths.map(read);
	const round = roundParts(files.flatMap(({ rules }) => rules));
	const defined = (sheets) => {
		const known = new Map();
		for (const [, name, value] of sheets.join("\n").matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) known.set(name, (known.get(name) ?? new Set()).add(value.trim()));
		return new Map([...known].map(([name, values]) => [name, [...values]]));
	};
	const everywhere = defined(files.flatMap(({ sheets }) => sheets));
	return files.flatMap(({ path, text, rules, sheets, markup }) => {
		const own = defined(sheets);
		const known = { get: (name) => own.get(name) ?? everywhere.get(name), has: (name) => own.has(name) || everywhere.has(name) };
		const found = [...inRules(rules, round, known), ...(markup ? [...inMarkup(markup, known), ...inCopy(markup)] : [])];
		const seen = new Set();
		return found
			.toSorted((a, b) => a.at - b.at)
			.flatMap(({ rule, at }) => {
				const start = text.lastIndexOf("\n", at - 1) + 1;
				const line = text.slice(0, start).split("\n").length;
				const key = `${rule} ${at}`;
				if (seen.has(key)) return [];
				seen.add(key);
				const from = Math.max(start, at - 60);
				return [{ file: path, line, column: at - start + 1, rule, excerpt: text.slice(from, from + 140).split("\n")[0].trim() }];
			});
	});
}

function main(argv) {
	const targets = argv.filter((argument) => argument !== "--json");
	if (targets.length === 0 || targets.some((target) => target.startsWith("--"))) throw new Error("usage: draft-guard.mjs [--json] <file or folder>...");
	const paths = targets.flatMap((target) => {
		const found = filesIn(target);
		if (found.length === 0) throw new Error(`${target}: nothing in it that this reads (styles, pages and components up to 1 MB, not minified)`);
		return found;
	});
	const findings = guard([...new Set(paths)]);
	if (argv.includes("--json")) console.log(JSON.stringify(findings, null, 2));
	else {
		for (const { file, line, column, rule, excerpt } of findings) console.log(`${file}:${line}:${column} ${rule}: ${REPAIR[rule]}\n    ${excerpt}`);
		console.log(`${paths.length} files read, ${findings.length === 0 ? "nothing found" : `${findings.length} found`}`);
	}
	process.exitCode = findings.length === 0 ? 0 : 1;
}

if (basename(process.argv[1] ?? "") === "draft-guard.mjs") {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		console.error(`draft-guard: ${error.message}`);
		process.exitCode = 2;
	}
}
