// The `## Faithful to` block of brief.md: what the report must stay faithful to. Until all its lines are settled, nothing that
// judges a report runs; collecting sources never waits for it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const FIELDS = ["as of", "sources allowed", "own calculations", "read against the sources", "languages", "identifier classes", "fallback"];
const CHOICES = { "read against the sources": ["yes", "no"], fallback: ["quote", "omit"] };
const ORIGINS = ["request", "user", "default", "pending"];

/** The settled lines as `{ field: value }`, or the list of what is still open. */
export function settled(task) {
	const path = join(task, "brief.md");
	if (!existsSync(path)) return { open: [`${path} is missing; write it with its "## Faithful to" block first`] };
	const text = readFileSync(path, "utf8");
	const blocks = [...text.matchAll(/^## Faithful to[ \t]*\r?\n([^]*?)(?=^## |(?![^]))/gm)];
	if (blocks.length !== 1) return { open: [`brief.md needs exactly one "## Faithful to" block, it has ${blocks.length}`] };
	const open = [];
	const values = {};
	for (const line of blocks[0][1].split(/\r?\n/)) {
		const found = /^\s*(?:[-*]\s+)?([a-z ]+?):\s*(.*?)\s*(?:\(([a-z]+)\))?\s*$/i.exec(line);
		if (!found || !FIELDS.includes(found[1].toLowerCase())) continue;
		const [field, value, origin] = [found[1].toLowerCase(), found[2], found[3]?.toLowerCase()];
		if (field in values) open.push(`"${field}" stands twice`);
		else if (origin !== undefined && !ORIGINS.includes(origin)) open.push(`"${field}": (${origin}) is none of ${ORIGINS.join(", ")}`);
		else if (origin === "pending" || /^pending$/i.test(value) || value === "") open.push(`"${field}" is still open`);
		else if (CHOICES[field] && !CHOICES[field].includes(value.toLowerCase())) open.push(`"${field}" is ${CHOICES[field].join(" or ")}, not "${value}"`);
		values[field] = value;
	}
	for (const field of FIELDS) if (!(field in values)) open.push(`"${field}" is missing`);
	return open.length ? { open } : { values };
}
