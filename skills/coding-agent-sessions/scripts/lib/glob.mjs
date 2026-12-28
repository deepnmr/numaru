// File name patterns over a folder: * and ? inside one name, ** for any depth of folders (links to folders are not
// followed there, so a loop of links cannot hold the scan up).
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const matcher = (part) => new RegExp(`^${part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`);
function entries(dir) {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}
const isDir = (dir, entry) => {
	if (entry.isDirectory()) return true;
	if (!entry.isSymbolicLink()) return false;
	try {
		return statSync(join(dir, entry.name)).isDirectory();
	} catch {
		return false;
	}
};

/** Paths under dir that match the pattern, sorted. A missing folder matches nothing. */
export function glob(dir, pattern) {
	const parts = pattern.split("/");
	const found = new Set();
	const walk = (here, index) => {
		if (index === parts.length) return;
		const part = parts[index];
		const last = index === parts.length - 1;
		if (part === "**") {
			walk(here, index + 1);
			for (const entry of entries(here)) if (entry.isDirectory()) walk(join(here, entry.name), index);
			return;
		}
		const test = matcher(part);
		for (const entry of entries(here)) {
			if (!test.test(entry.name)) continue;
			const path = join(here, entry.name);
			if (last) found.add(path);
			else if (isDir(here, entry)) walk(path, index + 1);
		}
	};
	walk(dir, 0);
	return [...found].sort();
}
