#!/usr/bin/env node
// Measures pages with Lighthouse in the installed Chrome, several times, and judges the middle result of each category.
//   node lighthouse.mjs <url>... [--runs 3] [--threshold 100] [--mobile-only | --desktop-only] [--out <folder>] [--install]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { executable } from "../../../src/browser/resolve.ts";

const usage = "usage: lighthouse.mjs <url>... [--runs 3] [--threshold 100] [--mobile-only | --desktop-only] [--out <folder>] [--install]";
const wantedVersion = "13";
const root = process.env.NUMARU_HOME || join(homedir(), ".numaru");
const ownFolder = join(root, "lighthouse");

function options(argv) {
	const found = { urls: [], runs: 3, threshold: 100, devices: ["mobile", "desktop"], out: "lighthouse", install: false };
	const whole = (text, least, most, flag) => {
		const value = Number(text);
		if (!Number.isInteger(value) || value < least || value > most) throw new Error(`${flag} takes a whole number from ${least} to ${most}`);
		return value;
	};
	for (let index = 0; index < argv.length; index++) {
		const flag = argv[index];
		if (flag === "--install") found.install = true;
		else if (flag === "--mobile-only") found.devices = ["mobile"];
		else if (flag === "--desktop-only") found.devices = ["desktop"];
		else if (flag === "--runs") found.runs = whole(argv[++index], 1, 9, flag);
		else if (flag === "--threshold") found.threshold = whole(argv[++index], 0, 100, flag);
		else if (flag === "--out" && argv[index + 1]) found.out = argv[++index];
		else if (/^https?:\/\//.test(flag)) found.urls.push(new URL(flag).href);
		else throw new Error(`${flag}: not understood\n${usage}`);
	}
	if (found.urls.length === 0 && !found.install) throw new Error(usage);
	return found;
}

/** The project's own Lighthouse goes before the one in numaru's folder. */
function lighthousePath() {
	for (const base of [process.cwd(), ownFolder]) {
		try {
			return createRequire(join(base, "package.json")).resolve("lighthouse");
		} catch {
			/* next place */
		}
	}
	return undefined;
}

function install() {
	mkdirSync(ownFolder, { recursive: true });
	const done = spawnSync("npm", ["install", "--prefix", ownFolder, "--no-audit", "--no-fund", "--ignore-scripts", `lighthouse@${wantedVersion}`], { stdio: ["ignore", "ignore", "inherit"] });
	if (done.status !== 0) throw new Error("npm could not install lighthouse");
}

const chromes = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"];

/** Without the first, Chrome on a Mac hangs when the home folder has no login keychain. */
const quiet = ["--use-mock-keychain", "--password-store=basic", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-component-update", "--disable-background-networking", "--disable-default-apps"];

async function openChrome() {
	const path = process.env.NUMARU_BROWSER || chromes.find((file) => existsSync(file)) || executable(root, "");
	const profile = mkdtempSync(join(tmpdir(), "numaru-lighthouse-"));
	const child = spawn(path, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, ...quiet, "about:blank"], { stdio: "ignore" });
	let ended = false;
	const end = new Promise((done) => {
		child.once("error", done);
		child.once("exit", done);
	}).then(() => {
		ended = true;
	});
	const close = async () => {
		child.kill();
		const stubborn = setTimeout(() => child.kill("SIGKILL"), 5000);
		await end;
		clearTimeout(stubborn);
		rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	};
	const portFile = join(profile, "DevToolsActivePort");
	for (const until = Date.now() + 20_000; Date.now() < until && !ended; await new Promise((done) => setTimeout(done, 50))) {
		const port = existsSync(portFile) ? Number(readFileSync(portFile, "utf8").split("\n")[0]) : 0;
		if (port > 0) return { port, path, close };
	}
	await close();
	throw new Error(`${path} did not open`);
}

const middle = (values) => values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** Every audit that costs points, dearest first. */
function losses(report) {
	const found = [];
	for (const [category, { auditRefs }] of Object.entries(report.categories))
		for (const { id, weight } of auditRefs) {
			const audit = report.audits[id];
			if (weight > 0 && typeof audit?.score === "number" && audit.score < 1) found.push({ category, id, title: audit.title, score: audit.score, weight, shown: audit.displayValue });
		}
	return found.sort((a, b) => b.weight * (1 - b.score) - a.weight * (1 - a.score));
}

async function main() {
	const { urls, runs, threshold, devices, out, install: mayInstall } = options(process.argv.slice(2));
	if (!lighthousePath() && mayInstall) install();
	const path = lighthousePath();
	if (!path) throw new Error(`Lighthouse is not installed. Run this again with --install to put it into ${ownFolder}, or add it to the project.`);
	if (urls.length === 0) return;
	const { default: lighthouse, desktopConfig } = await import(pathToFileURL(path).href);
	mkdirSync(out, { recursive: true });
	const results = [];
	let browser;
	for (const [number, url] of urls.entries())
		for (const device of devices) {
			const reports = [];
			for (let run = 1; run <= runs; run++) {
				const chrome = await openChrome();
				browser = chrome.path;
				try {
					const { lhr } = await lighthouse(url, { port: chrome.port, output: "json", logLevel: "error", onlyCategories: ["performance", "accessibility", "best-practices", "seo"] }, device === "desktop" ? desktopConfig : undefined);
					if (lhr.runtimeError) throw new Error(`${url}: ${lhr.runtimeError.message}`);
					reports.push(lhr);
				} finally {
					await chrome.close();
				}
			}
			const performance = (report) => report.categories.performance.score ?? 0;
			const typical = reports.find((report) => performance(report) === middle(reports.map(performance)));
			const report = join(out, `${number + 1}-${device}.json`);
			writeFileSync(report, JSON.stringify(typical));
			const scores = {};
			const spread = {};
			for (const category of Object.keys(typical.categories)) {
				const all = reports.map((item) => Math.round((item.categories[category].score ?? 0) * 100));
				scores[category] = middle(all);
				spread[category] = all;
			}
			results.push({ url, device, scores, spread, pass: Object.values(scores).every((score) => score >= threshold), losses: losses(typical).slice(0, 20), report });
		}
	const pass = results.every((result) => result.pass);
	console.log(JSON.stringify({ pass, threshold, runs, browser, headlessShell: /headless.shell/i.test(browser), results }, null, 2));
	if (!pass) process.exitCode = 1;
}

const fail = (error) => {
	console.error(`lighthouse: ${error.message}`);
	process.exitCode = 2;
};
// Lighthouse leaves some failures of the connection to nobody.
process.on("unhandledRejection", fail);
main().catch(fail);
