#!/usr/bin/env node
// The no-site-name rule: the engine (scripts/ and its data) names no site, brand or target host, so it stays a general
// chain and does not lean towards one site. Run it after every change to the engine.
//   node bias-check.mjs [--strict] [--root <skill folder>]      --strict also reads references/
// Exit 0 clean, 1 with a list of lines. A line that must name one (an explanation, a test fixture) carries NOTE-BIAS-OK.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Names that must not appear. Not complete: every hit is for a person to judge. */
export const BRANDS = ["coupang", "11st", "11번가", "musinsa", "무신사", "fmkorea", "에펨코리아", "dcinside", "디시인사이드", "ohou", "오늘의집", "kurly", "마켓컬리", "daangn", "당근", "naver.com", "blog.naver", "shopping.naver", "daum.net", "kakao.com"];
/** Hosts that are no target: examples, documentation, the neutral Referer, a test endpoint, and archive and reader infrastructure. */
export const ALLOWED_HOSTS = new Set(["example.com", "example.org", "example.net", "localhost", "127.0.0.1", "curl.se", "playwright.dev", "nodejs.org", "npmjs.com", "www.google.com", "google.com", "httpbin.org", "archive.org", "web.archive.org", "r.jina.ai", "relay.invalid"]);
const HOST = /https?:\/\/[\w.-]+|[\w-]+\.(?:com|net|org|co\.kr|kr|io)\b/gi;
const EXTENSIONS = new Set([".mjs", ".js", ".ts", ".py", ".json", ".yaml", ".yml", ".md"]);
const SKIP = new Set(["node_modules", "__pycache__", ".git", ".venv", "dist", "build"]);

function* files(folder) {
	let names;
	try {
		names = readdirSync(folder);
	} catch {
		return;
	}
	for (const name of names.sort()) {
		if (SKIP.has(name)) continue;
		const path = join(folder, name);
		if (statSync(path).isDirectory()) yield* files(path);
		else if (EXTENSIONS.has(extname(name)) && name !== "bias-check.mjs") yield path;
	}
}

export function scan(root, { strict = false } = {}) {
	const found = [];
	let scanned = 0;
	for (const folder of strict ? ["scripts", "references"] : ["scripts"])
		for (const path of files(join(root, folder))) {
			scanned += 1;
			readFileSync(path, "utf8")
				.split("\n")
				.forEach((line, index) => {
					if (line.includes("NOTE-BIAS-OK")) return;
					const where = `${relative(root, path)}:${index + 1}`;
					const brand = BRANDS.find((name) => line.toLowerCase().includes(name));
					if (brand) return found.push(`${where}: brand ${brand}: ${line.trim().slice(0, 120)}`);
					for (const [match] of line.matchAll(HOST)) {
						const host = match.toLowerCase().split("//").at(-1).split("/")[0];
						if (ALLOWED_HOSTS.has(host) || host.endsWith(".example.com") || host.endsWith(".example.org")) continue;
						found.push(`${where}: host ${host}: ${line.trim().slice(0, 120)}`);
						break;
					}
				});
		}
	return { scanned, found };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const argv = process.argv.slice(2);
	const at = argv.indexOf("--root");
	const root = at >= 0 ? argv[at + 1] : dirname(dirname(fileURLToPath(import.meta.url)));
	const { scanned, found } = scan(root, { strict: argv.includes("--strict") });
	console.log(JSON.stringify({ scanned, clean: found.length === 0, found }, null, 2));
	if (found.length) console.error("Remove the name (best), or mark an explaining line with NOTE-BIAS-OK, or move official API notes to references/.");
	process.exitCode = found.length ? 1 : 0;
}
