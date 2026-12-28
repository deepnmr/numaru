#!/usr/bin/env node
// What cached input saved on the user's own sessions in the pi format (numaru, mitdol, senpi, oh-my-pi, gajae-code),
// priced with models.dev. Prints one JSON object; the figures are an estimate.
//   node savings.mjs [<session file or folder>...] [--prices <models.dev api.json>] [--offline]
// Without paths it reads the session folders of those products in the home folder.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const usage = "usage: savings.mjs [<session file or folder>...] [--prices <file>] [--offline]";
const catalogUrl = "https://models.dev/api.json";
const homes = [".numaru", ".mitdol", ".kbsi", ".omo", ".senpi", ".pi", ".omp", ".gjc"];

function options(argv) {
	const found = { paths: [], prices: undefined, offline: false };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--offline") found.offline = true;
		else if (arg === "--prices") {
			if (argv[index + 1] === undefined) throw new Error(usage);
			found.prices = resolve(argv[++index]);
		} else if (arg.startsWith("--")) throw new Error(usage);
		else found.paths.push(resolve(arg));
	}
	return found;
}
function jsonlFiles(path) {
	let info;
	try {
		info = statSync(path);
	} catch {
		return [];
	}
	if (info.isFile()) return path.endsWith(".jsonl") ? [path] : [];
	if (!info.isDirectory()) return [];
	return readdirSync(path).flatMap((name) => jsonlFiles(join(path, name)));
}
const defaultFolders = () => homes.map((name) => join(homedir(), name, "agent", "sessions"));

async function catalogOf(opts) {
	if (opts.prices) return { catalog: JSON.parse(readFileSync(opts.prices, "utf8")), source: opts.prices };
	if (opts.offline) return { catalog: undefined, source: "unavailable" };
	try {
		const response = await fetch(catalogUrl, { signal: AbortSignal.timeout(20_000) });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return { catalog: await response.json(), source: catalogUrl };
	} catch (error) {
		return { catalog: undefined, source: "unavailable", problem: String(error instanceof Error ? error.message : error) };
	}
}

/** The price of a model: by provider and model first, else the first provider (sorted) that lists the model id (models sorted). */
export function priceFor(catalog, provider, model) {
	if (catalog === undefined || catalog === null) return undefined;
	const direct = catalog[provider]?.models?.[model]?.cost;
	if (direct !== undefined) return { provider, cost: direct };
	for (const providerId of Object.keys(catalog).sort())
		for (const modelId of Object.keys(catalog[providerId]?.models ?? {}).sort()) if (modelId === model) return { provider: providerId, cost: catalog[providerId].models[modelId].cost };
	return undefined;
}
const priced = (cost) => cost !== undefined && cost !== null && ["input", "output", "cache_read", "cache_write"].every((field) => Number.isFinite(cost[field]));
const count = (value) => (Number.isFinite(value) ? value : 0);

/**
 * The usage entries of one file in line order. A line whose timestamp does not parse is skipped, a model_change too.
 * Usage is attributed to the message's own provider and model when it names both, else to the latest model_change;
 * before the first one, to the first model_change of the file. Without any, the entry is left out.
 */
export function readSession(text) {
	const rows = [];
	let unreadable = 0;
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		try {
			rows.push(JSON.parse(line));
		} catch {
			unreadable++;
		}
	}
	const first = rows.find((row) => row?.type === "model_change");
	let active = first === undefined ? undefined : { provider: first.provider, model: first.modelId };
	let malformed = 0;
	const entries = [];
	for (const row of rows) {
		if (row === null || typeof row !== "object") continue;
		if (row.timestamp !== undefined && Number.isNaN(Date.parse(row.timestamp))) {
			malformed++;
			continue;
		}
		if (row.type === "model_change") {
			active = { provider: row.provider, model: row.modelId };
			continue;
		}
		const message = row.type === "message" ? row.message : undefined;
		if (message?.usage === undefined || message.usage === null) continue;
		const identity = message.provider !== undefined && message.model !== undefined ? { provider: message.provider, model: message.model } : active;
		if (identity === undefined) continue;
		const { input, output, cacheRead, cacheWrite } = message.usage;
		entries.push({ identity, usage: { input: count(input), output: count(output), cacheRead: count(cacheRead), cacheWrite: count(cacheWrite) } });
	}
	return { entries, malformed, unreadable };
}

const round = (value) => Math.round(value * 100) / 100;
export function summarize(files, catalog) {
	const totals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
	const models = new Map();
	const sessions = { read: 0, counted: 0, insufficient: 0, zeroInput: 0 };
	let [actual, savings, malformed, unreadable] = [0, 0, 0, 0];
	for (const { path, text } of files) {
		const session = readSession(text);
		sessions.read++;
		malformed += session.malformed;
		unreadable += session.unreadable;
		const input = session.entries.reduce((sum, { usage }) => sum + usage.input + usage.cacheRead + usage.cacheWrite, 0);
		if (input === 0) {
			sessions.zeroInput++;
			continue;
		}
		const withPrice = session.entries.map((entry) => ({ ...entry, price: priceFor(catalog, entry.identity.provider, entry.identity.model) }));
		if (withPrice.some((entry) => !priced(entry.price?.cost))) {
			sessions.insufficient++;
			continue;
		}
		sessions.counted++;
		for (const { identity, usage, price } of withPrice) {
			const cost = (usage.input * price.cost.input + usage.output * price.cost.output + usage.cacheRead * price.cost.cache_read + usage.cacheWrite * price.cost.cache_write) / 1_000_000;
			const saved = (usage.cacheRead * (price.cost.input - price.cost.cache_read)) / 1_000_000;
			for (const field of Object.keys(totals)) totals[field] += usage[field];
			actual += cost;
			savings += saved;
			const name = `${identity.provider}/${identity.model}`;
			const row = models.get(name) ?? { provider: identity.provider, model: identity.model, pricedAs: `${price.provider}/${identity.model}`, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, actualCost: 0, savings: 0, sessions: new Set() };
			for (const field of ["input", "cacheRead", "cacheWrite", "output"]) row[field] += usage[field];
			row.actualCost += cost;
			row.savings += saved;
			row.sessions.add(path);
			models.set(name, row);
		}
	}
	const allInput = totals.input + totals.cacheRead + totals.cacheWrite;
	return {
		estimate: true,
		sessions,
		skippedLines: { malformedTimestamp: malformed, unreadable },
		...totals,
		cacheRatePct: allInput === 0 ? 0 : round((totals.cacheRead / allInput) * 100),
		actualCost: round(actual),
		baselineCost: round(actual + savings),
		savings: round(savings),
		byModel: [...models.values()]
			.map(({ sessions: used, actualCost, savings: saved, ...row }) => ({ ...row, sessions: used.size, actualCost: round(actualCost), savings: round(saved) }))
			.sort((a, b) => b.savings - a.savings || a.model.localeCompare(b.model)),
	};
}

export async function main(argv) {
	const opts = options(argv);
	const paths = (opts.paths.length > 0 ? opts.paths : defaultFolders()).flatMap(jsonlFiles);
	const files = [...new Set(paths)].sort((a, b) => basename(a).localeCompare(basename(b)) || a.localeCompare(b)).map((path) => ({ path, text: readFileSync(path, "utf8") }));
	const { catalog, source, problem } = await catalogOf(opts);
	return { pricing: source, ...(problem ? { pricingProblem: problem } : {}), ...summarize(files, catalog) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).then(
		(result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`),
		(error) => {
			process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
			process.exit(2);
		},
	);
}
