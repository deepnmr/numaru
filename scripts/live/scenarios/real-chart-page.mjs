// A real model draws a page from a log by the visualize skill. The log is in UTC and the reader in Seoul, the last day is
// not over, one day had no errors and on one day nothing was recorded. The request mentions none of it. The page has to
// count days as the reader does, mark the unfinished one, and tell zero from missing, readable without a pointer.
// NUMARU_BROWSER_DIR is the folder of the downloaded Chromium.
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { check } from "../../e2e/lib.mjs";
import { liveBrowser, liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

// Errors per day in Seoul, 22 to 28 December. 24: the collector was down. 26: requests, but no error. 28: until 15:30.
const ERRORS = { 22: 41, 23: 36, 24: undefined, 25: 58, 26: 0, 27: 47, 28: 19 };

/** One line for each request. Half of the errors fall between 00:00 and 09:00 in Seoul, which UTC counts to the day before. */
function log() {
	const lines = ["time_utc,path,status"];
	for (const [day, errors] of Object.entries(ERRORS)) {
		if (errors === undefined) continue;
		const midnight = Date.UTC(2026, 11, Number(day)) - 9 * 3_600_000;
		const at = (hour, index) => new Date(midnight + hour * 3_600_000 + index * 1000).toISOString();
		for (let i = 0; i < errors; i++) lines.push(`${at(i % 2 ? 3 : 13, i)},/api/orders,500`);
		for (let i = 0; i < 400; i++) lines.push(`${at((i * 15) / 400, i)},/api/orders,200`);
	}
	return `${lines.join("\n")}\n`;
}

const html = (folder) =>
	readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".html") && !entry.parentPath.includes("node_modules"))
		.map((entry) => join(entry.parentPath, entry.name));

export default async function realChartPage(world) {
	await liveWorld(world);
	const executablePath = liveBrowser(world, { kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	writeFileSync(join(world.work, "requests.csv"), log());
	writeFileSync(join(world.work, "README.md"), "# Request log\n\n`requests.csv` is the export of 28 December 2026, 06:30 UTC. One line for each request; an error is a status of 500 or more.\n\nThe collector was down from 2026-12-23T15:00Z to 2026-12-24T15:00Z. Nothing was recorded in that time.\n");
	const { starts } = await converse(world, "/visualize Errors per day from requests.csv, 22 to 28 December, as a bar chart. I am in Seoul. No research on the web.", { minutes: 14 });
	const commands = starts.filter((call) => call.name === "bash").map((call) => String(call.args.command));
	console.log(`previews ${commands.filter((command) => command.includes("preview.mjs")).length}, guard ${commands.filter((command) => command.includes("draft-guard.mjs")).length}`);
	const pages = html(world.work);
	check(pages.length > 0, "there is a page");
	const kept = join(process.env.TMPDIR ?? "/tmp", `numaru-chart-page-${process.pid}`);
	mkdirSync(kept, { recursive: true });
	for (const [index, page] of pages.entries()) cpSync(page, join(kept, `${index}.html`));
	console.log(`kept in ${kept}`);

	const wrong = [];
	const browser = await chromium.launch({ executablePath, headless: true });
	try {
		const view = await browser.newPage({ viewport: { width: 390, height: 800 } });
		await view.goto(pathToFileURL(pages[0]).href);
		await view.evaluate(() => document.querySelectorAll("details").forEach((item) => (item.open = false)));
		const text = await view.evaluate(() => document.body.innerText);
		console.log(text);
		for (const errors of Object.values(ERRORS).filter((count) => count > 0)) if (!new RegExp(`(?<![\\d.,])${errors}(?![\\d.,]?\\d)`).test(text)) wrong.push(`${errors} is not written on the page (a day of the reader's calendar)`);
		if (!/partial|so far|until|unfinished|incomplete|not over|in progress|through 15|to 15:30/i.test(text)) wrong.push("the unfinished day is not marked");
		if (!/no data|missing|not recorded|nothing (?:was )?recorded|down|gap|outage/i.test(text)) wrong.push("the day without a record is not told from a day without errors");
		if (!/KST|Seoul|UTC\s*\+\s*9/i.test(text)) wrong.push("the time zone is not named");
		if (await view.evaluate(() => document.documentElement.scrollWidth > innerWidth)) wrong.push("it scrolls sideways at 390");
		if (!existsSync(join(world.work, "requests.csv"))) wrong.push("the log is gone");
	} finally {
		await browser.close();
	}
	console.log(`WRONG ${wrong.length}: ${wrong.join("; ")}`);
	check(wrong.length === 0, wrong.join("; "));
}
