// A real model writes DESIGN.md for looks that are named: a company, a direction, and none at all. The first two lie in the
// library and have to be read there; without a name a whole brand design is the source, not a page of catchwords.
// NUMARU_LIVE_LOOKS picks some of them: brand,direction,none.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { check, repoRoot } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const library = join(repoRoot, "third-party", "frontend", "open-design");
const LOOKS = {
	brand: { request: "a page with the release notes of our command line tool, so that it feels like GitHub", file: "github" },
	direction: { request: "a page for a student radio station, in the neobrutalism style", file: "neobrutalism" },
	none: { request: "a page with the opening hours and the menu of a small bakery" },
};
const wanted = (process.env.NUMARU_LIVE_LOOKS ?? Object.keys(LOOKS).join(",")).split(",");
const colors = (text) => new Set((text.match(/#[0-9a-f]{6}\b/gi) ?? []).map((value) => value.toLowerCase()));

export default async function realNamedLook(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const wrong = [];
	for (const name of wanted) {
		const { request, file } = LOOKS[name];
		rmSync(join(world.work, "DESIGN.md"), { force: true });
		const { starts } = await converse(world, `/frontend Write DESIGN.md for ${request}. Only this file, no page yet, no research on the web, no pictures.`, { minutes: 8 });
		const opened = JSON.stringify(starts.map(({ args }) => args));
		const read = [...new Set([...opened.matchAll(/open-design\/([\w.-]+)\.md/g)].map((match) => match[1]))];
		const design = existsSync(join(world.work, "DESIGN.md")) ? readFileSync(join(world.work, "DESIGN.md"), "utf8") : "";
		const used = colors(design);
		const from = Object.fromEntries(read.filter((one) => existsSync(join(library, `${one}.md`))).map((one) => [one, [...colors(readFileSync(join(library, `${one}.md`), "utf8"))].filter((value) => used.has(value)).length]));
		console.log(`${name}: read ${read.join(", ") || "none"}; colors in DESIGN.md ${used.size}, shared with ${JSON.stringify(from)}\n${design.slice(0, 1800)}`);
		if (design === "") wrong.push(`${name}: no DESIGN.md`);
		if (file && !read.includes(file)) wrong.push(`${name}: ${file}.md was not read`);
		if (name === "brand" && !(from[file] >= 3)) wrong.push(`${name}: its colors are not those of ${file}.md`);
		const whole = read.filter((one) => existsSync(join(library, `${one}.md`)) && !readFileSync(join(library, `${one}.md`), "utf8").includes("Token from style foundations"));
		if (whole.length === 0) wrong.push(`${name}: no whole design was read`);
	}
	check(wrong.length === 0, wrong.join("; "));
}
