import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { defect } from "./codes.mjs";
import { Refused, sha256 } from "./keep.mjs";
import { attribute, decode, tokens } from "./page.mjs";

const statuses = new Set(["supported", "partial", "refuted", "unresolved"]);
const valid = (row) => /^C\d+$/.test(row?.claim_id) && row.statement?.trim() && ["normal", "high"].includes(row.risk) && statuses.has(row.status);
export function indexClaims(task) {
	const source = readFileSync(join(task, "claims.md"), "utf8");
	const claims = [];
	const verified = new Set();
	let columns;
	let listing = false;
	for (const line of source.split(/\r?\n/)) {
		if (/^#+\s/.test(line)) {
			listing = /^#+\s+verified[- ]claims\s*$/i.test(line);
			columns = undefined;
		}
		const item = /^\s*[-*+]\s+(C\d+)\b/.exec(line);
		if (listing && item) verified.add(item[1]);
		if (!line.includes("|")) continue;
		const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
		if (cells.includes("claim_id") && cells.includes("statement")) {
			columns = cells.map((name) => name.replace(/^risk[ _]tier$/, "risk"));
			listing = false;
			continue;
		}
		if (listing && /^C\d+$/.test(cells[0])) verified.add(cells[0]);
		if (!columns || /^[: -]+$/.test(cells[0])) continue;
		const row = Object.fromEntries(columns.map((name, i) => [name, cells[i]]));
		if (!valid(row) || claims.some((one) => one.claim_id === row.claim_id)) throw new Refused(`Invalid or duplicate claim: ${line}`);
		claims.push({ ...row, fact_ids: row.fact_ids?.split(/[,\s]+/).filter(Boolean) ?? [] });
	}
	if (!claims.length) throw new Refused("claims.md needs a claim table");
	for (const row of claims) row.in_verified = verified.delete(row.claim_id);
	if (verified.size) throw new Refused(`Unknown verified claims: ${[...verified]}`);
	writeFileSync(join(task, "claims.json"), JSON.stringify({ source_sha256: sha256(source), claims }, null, 2) + "\n");
	return claims.length;
}

function readClaims(task) {
	const file = join(task, "claims.json");
	if (!existsSync(file)) return [];
	const index = JSON.parse(readFileSync(file, "utf8"));
	if (index.source_sha256 && index.source_sha256 !== sha256(readFileSync(join(task, "claims.md")))) return [];
	return index.claims;
}

const csvUnit = (unit) => /[,"\n]/.test(unit) ? `"${unit.replaceAll('"', '""')}"` : unit;
export function chartCsv(rows) {
	return ["fact_id,plot_value,unit", ...rows.map((row) => `${row.fact_id},${row.value},${csvUnit(row.unit ?? "")}`)].join("\n") + "\n";
}
export const plotRows = (ledger) => ledger.rows.filter((row) => row.status === "active" && row.kind !== "quote");
function chartRows(file, path, rows) {
	if (!path || !/\.csv$/i.test(path)) throw new Refused("Missing data-chart-source CSV");
	const root = realpathSync(dirname(file));
	const asset = realpathSync(resolve(root, path));
	if (!asset.startsWith(root + sep)) throw new Refused("Chart data outside the report folder");
	const csv = readFileSync(asset, "utf8").replaceAll("\r\n", "\n").trimEnd();
	const selected = csv.split("\n").slice(1).map((line) => rows.find((row) => row.fact_id === line.split(",")[0]));
	if (!selected.length || selected.includes(undefined) || new Set(selected).size !== selected.length || chartCsv(selected).trimEnd() !== csv) throw new Refused(`${path} differs from ledger export`);
	return selected;
}
function onGrid(value, rest) {
	const [min, max, step] = ["min", "max", "step"].map((key) => Number(attribute(rest, `data-tick-${key}`) || NaN));
	const n = (value - min) / step;
	return step > 0 && value >= min && value <= max && Math.abs(n - Math.round(n)) < 1e-8;
}

// SVG is intentionally absent from the prose reader. Check its text independently.
export function bindings(task, { file, text, ledger, inspect }) {
	const issues = [];
	const chartError = (message) => issues.push(defect("chart_value_untraceable", message));
	let claims;
	let gaps = false;
	function claim(id) {
		try {
			claims ??= readClaims(task);
			const matches = claims.filter((row) => row.claim_id === id);
			const [row] = matches;
			if (matches.length === 1 && valid(row) && (gaps || (["supported", "partial"].includes(row.status) && (row.risk === "normal" || row.in_verified === true)))) {
				for (const fact of row.fact_ids ?? []) inspect(fact);
				return;
			}
		} catch (error) {
			if (!(error instanceof SyntaxError || error instanceof TypeError || error.code)) throw error;
		}
		issues.push(defect("claim_status_invalid", `Ineligible claim ${id || "(empty)"}`));
	}
	const stack = [];
	for (const { name, rest, closes, text: chunk } of tokens(text)) {
		if (!name) {
			const sink = stack.findLast((node) => node.body !== undefined);
			if (sink) sink.body += decode(chunk);
			continue;
		}
		if (closes) {
			const index = stack.findLastIndex((node) => node.name === name);
			if (index < 0) continue;
			const [node] = stack.splice(index);
			if (/^h[1-6]$/.test(name)) gaps = /^(gaps|contradictions|open)$/i.test(node.body.trim());
			if (name !== "text") continue;
			const grid = stack.findLast((item) => item.grid);
			const chart = stack.findLast((item) => item.rows);
			for (const [label, raw, unit] of node.body.matchAll(/([-+−]?\d+(?:\.\d+)?)\s*([%\p{L}]+)?/gu)) {
				const value = Number(raw.replace("−", "-"));
				if (!chart || !(grid ? onGrid(value, grid.rest) : chart.rows.some((row) => row.value === value && (!unit || row.unit === unit)))) chartError(`Unmatched chart label ${label}`);
			}
			continue;
		}
		const id = attribute(rest, "data-claim");
		if (id !== undefined) claim(id);
		if (!["figure", "svg", "g", "text"].includes(name) && !/^h[1-6]$/.test(name)) continue;
		const node = { name, rest, grid: /data-tick-/i.test(rest) };
		if (name === "text" || name.startsWith("h")) node.body = "";
		const path = attribute(rest, "data-chart-source");
		if (path !== undefined) {
			try {
				node.rows = chartRows(file, path, plotRows(ledger));
				for (const row of node.rows) inspect(row.fact_id);
			} catch (error) {
				if (!(error instanceof Refused || error.code)) throw error;
				chartError(error.message);
			}
		}
		if (name === "svg" && !node.rows && stack.some((item) => item.name === "figure") && !stack.some((item) => item.rows)) chartError("Figure needs data-chart-source");
		if (!rest.endsWith("/")) stack.push(node);
	}
	return issues;
}
