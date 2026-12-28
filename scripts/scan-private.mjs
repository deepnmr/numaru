#!/usr/bin/env node
// Fails when a tracked or staged file holds a home path, a phone number, or a word from the private list.
// The private list (one regular expression per line) stays outside the repository:
// its path comes from NUMARU_PRIVATE_PATTERNS or from the git config key numaru.privatePatterns.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const builtIn = [
	{ name: "home path", pattern: /\/(?:Users|home)\/(?!(?:me|you|user|name|example|runner|shared)\b)[A-Za-z][\w.-]*\// },
	{ name: "phone number", pattern: /(?<![\w.-])(?:\+?\d{1,3}[ -])?\(?\d{2,3}\)?[ -]\d{3,4}[ -]\d{4}(?![\w-])/ },
];
/** Read and found harmless in third-party/: lists of screen widths and a made-up number that shows how real data looks. */
const notPhones = ["375 768 1024", "414 768 1024", "+1 (312) 847-1928"];
let listPath = process.env.NUMARU_PRIVATE_PATTERNS ?? "";
if (listPath === "") {
	try {
		listPath = git("config", "--get", "numaru.privatePatterns");
	} catch {
		listPath = "";
	}
}
const extra = [];
if (listPath !== "") {
	if (!existsSync(listPath)) {
		console.error(`scan-private: private pattern list not found: ${listPath}`);
		process.exit(2);
	}
	for (const line of readFileSync(listPath, "utf8").split("\n")) {
		const text = line.trim();
		if (text === "" || text.startsWith("#")) continue;
		// A line that starts with (?i) ignores case; other lines match the exact case.
		extra.push({ name: "private list", pattern: text.startsWith("(?i)") ? new RegExp(text.slice(4), "i") : new RegExp(text) });
	}
}
const rules = [...builtIn, ...extra];
const files = [...new Set([...git("ls-files").split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")])].filter(
	(file) => file !== "" && existsSync(file) && !/\.(png|jpg|gif|tgz|lock)$/.test(file),
);
const hits = [];
for (const file of files) {
	const lines = readFileSync(file, "utf8").split("\n");
	lines.forEach((line, index) => {
		const withoutKnown = notPhones.reduce((text, known) => text.replaceAll(known, ""), line);
		for (const rule of rules) if (rule.pattern.test(rule.name === "phone number" ? withoutKnown : line)) hits.push(`${file}:${index + 1}: ${rule.name}`);
	});
}
console.log(`scan-private: ${files.length} files, ${rules.length} rules (${extra.length} from the private list), ${hits.length} hits`);
for (const hit of hits) console.log(hit);
if (process.argv.includes("--require-list") && extra.length === 0) {
	console.error("scan-private: the private list is required but empty or not configured");
	process.exit(2);
}
process.exit(hits.length === 0 ? 0 : 1);
