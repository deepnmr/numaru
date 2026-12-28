#!/usr/bin/env node
// What users see names this product only: no text tells them to run another agent product's command,
// and every command a message tells them to run starts with nmr (or is an ordinary tool such as git).
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { finish, repoRoot } from "./lib/run.mjs";

// Names are assembled so that this file itself passes the scan.
const others = ["kb" + "si", "om" + "o", "sen" + "pi", "open" + "code", "oh-my-", "clau" + "de code", "code" + "x cli"];
const otherPattern = new RegExp(`(^|[^a-z0-9-])(${others.join("|")})([^a-z0-9]|$)`, "i");
const ordinary = new Set(["nmr", "git", "bun", "node", "npm", "ast-grep", "ocx", "sh", "swiftc", "xcode-select", "mitdol", "ego-browser", "cd", "tar", "export", "mkdir", "rm"]);
const userFacing = ["src", "agents", "skills", "bin", "native"];
const docs = ["README.md", "docs/INSTALL.md", "docs/CONFIG.md", "docs/SURFACE.md", "docs/UPPER-LAYER.md", "docs/ARCHITECTURE.md", "docs/BROWSER-ATTACH.md"];

function* walk(path) {
	if (!existsSync(path)) return;
	const info = lstatSync(path);
	if (info.isDirectory()) for (const name of readdirSync(path).sort()) yield* walk(join(path, name));
	else if ([".ts", ".mjs", ".md", ".json", ".swift", ".sh"].includes(extname(path))) yield path;
}

const problems = [];
let scanned = 0;
for (const file of [...userFacing.flatMap((entry) => [...walk(join(repoRoot, entry))]), ...docs.map((entry) => join(repoRoot, entry)).filter(existsSync)]) {
	scanned++;
	const name = relative(repoRoot, file);
	readFileSync(file, "utf8").split("\n").forEach((line, index) => {
		if (otherPattern.test(line)) problems.push(`${name}:${index + 1}: names another product: ${line.trim().slice(0, 90)}`);
		// A command the text tells someone to run: "run `x ...`", "Run: x ...", "use `x ...`".
		for (const match of line.matchAll(/\b(?:run|use|try|execute|install with)[: ]+`([a-z][\w.-]*)(?: [^`]*)?`/gi)) {
			if (!ordinary.has(match[1])) problems.push(`${name}:${index + 1}: tells the user to run "${match[1]}"`);
		}
	});
}
if (scanned === 0) problems.push("nothing was scanned");
finish("check-names", problems, `${scanned} files`);
