#!/usr/bin/env node
// The browser step of the fetch chain: the installed Google Chrome (its real TLS stack, not a bundled Chromium), on a
// profile of the chain's own, prints the page's HTML. Reads JSON on stdin:
//   {"url", "profileDir", "waitSelector"?, "timeout"? (ms, 60000), "headless"? (false), "mobile"? (false), "device"? ("iPhone 13 Pro")}
// Exit 0 with HTML on stdout, 1 on failure, 2 on a wrong call. Best-effort steps that fail are told on stderr.
// SIGTERM closes Chrome first (playwright does that); when the program that started this one is gone, it ends the same way.
// No branch on any host: every site detail comes in the input.
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { libraryPath } from "../../../src/browser/resolve.ts";

const numaru = process.env.NUMARU_HOME || join(homedir(), ".numaru");
const warn = (step, error) => process.stderr.write(`best-effort ${step} failed: ${error instanceof Error ? `${error.name}: ${error.message.split("\n")[0]}` : String(error)}\n`);
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** playwright-extra with the stealth plugin when both were installed into numaru's folder (fetch.mjs --install-stealth). */
function stealthy(core) {
	const require = createRequire(join(numaru, "ultimate-browsing", "node", "package.json"));
	let extra;
	let plugin;
	try {
		extra = require("playwright-extra");
		plugin = require("puppeteer-extra-plugin-stealth");
	} catch (error) {
		if (error.code !== "MODULE_NOT_FOUND") throw error;
		warn("optional stealth modules", error);
		return core.chromium;
	}
	const chromium = extra.addExtra(core.chromium);
	chromium.use(plugin());
	return chromium;
}

const starter = process.ppid;
setInterval(() => process.ppid !== starter && process.kill(process.pid, "SIGTERM"), 1000).unref();

async function main() {
	let input = "";
	for await (const chunk of process.stdin) input += chunk;
	const args = JSON.parse(input || "{}");
	if (!args.url || !args.profileDir) {
		process.stderr.write("url and profileDir are needed\n");
		return 2;
	}
	const timeout = args.timeout || 60_000;
	const navigation = Math.min(timeout, 90_000);
	const loaded = await import(pathToFileURL(libraryPath(numaru)).href);
	const core = loaded.chromium ? loaded : loaded.default;
	const device = args.mobile ? core.devices[args.device || "iPhone 13 Pro"] : null;
	if (args.mobile && !device) {
		process.stderr.write(`unknown device: ${args.device}\n`);
		return 2;
	}
	const chromium = stealthy(core);
	let context;
	try {
		context = await chromium.launchPersistentContext(args.profileDir, {
			...(process.env.NUMARU_BROWSER ? { executablePath: process.env.NUMARU_BROWSER } : { channel: "chrome" }),
			args: ["--disable-blink-features=AutomationControlled"],
			ignoreDefaultArgs: ["--enable-automation"],
			headless: args.headless ?? false,
			...(device ?? { viewport: { width: 1366, height: 900 } }),
		});
		const page = context.pages()[0] ?? (await context.newPage());
		const root = `${new URL(args.url).origin}/`;
		if (!args.mobile && root !== args.url)
			try {
				// Bot managers set their session cookie on a first visit; landing deep at once is the classic first refusal.
				await page.goto(root, { waitUntil: "domcontentloaded", timeout: navigation });
				await pause(3500);
			} catch (error) {
				warn("warm-up visit", error);
			}
		await page.goto(args.url, { waitUntil: "domcontentloaded", timeout: navigation });
		if (!args.mobile) await pause(2500);
		if (args.waitSelector) {
			try {
				await page.waitForSelector(args.waitSelector, { timeout: Math.min(timeout, 20_000) });
			} catch (error) {
				warn("waiting for the selector", error);
				if (!args.mobile)
					try {
						await page.reload({ waitUntil: "domcontentloaded", timeout: navigation });
						await pause(2000);
						await page.waitForSelector(args.waitSelector, { timeout: 10_000 }).catch((again) => warn("waiting for the selector after a reload", again));
					} catch (again) {
						warn("reload", again);
					}
			}
		} else if (!args.mobile) await pause(2000);
		process.stdout.write(await page.content());
		return 0;
	} catch (error) {
		process.stderr.write(`${error.name}: ${error.message.split("\n")[0]}\n`);
		return 1;
	} finally {
		await context?.close().catch((error) => warn("closing the browser", error));
	}
}

process.exitCode = await main();
