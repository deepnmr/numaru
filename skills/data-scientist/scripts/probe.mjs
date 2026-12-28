#!/usr/bin/env node
// node probe.mjs <file>...   size of each file, free memory, free disk, cores, and where the work fits.
// The estimate of memory is a range: text formats grow 2 to 5 times when loaded, Parquet up to 10 times.
// "memory" means the high end stays within a quarter of free memory; "stream" means even the low end does not fit in it.
import { statfsSync, statSync } from "node:fs";
import { availableParallelism, freemem, tmpdir, totalmem } from "node:os";
import { extname, resolve } from "node:path";

const GROWTH = { ".csv": [2, 5], ".tsv": [2, 5], ".json": [2, 5], ".jsonl": [2, 5], ".ndjson": [2, 5], ".parquet": [1, 10], ".arrow": [1, 1.5], ".feather": [1, 1.5] };
const gib = (bytes) => Math.round((bytes / 2 ** 30) * 100) / 100;
const mib = (bytes) => Math.round((bytes / 2 ** 20) * 10) / 10;
const disk = (path) => {
	try {
		const info = statfsSync(path);
		return gib(info.bavail * info.bsize);
	} catch {
		return null;
	}
};

const free = freemem();
const files = process.argv.slice(2).map((name) => {
	const path = resolve(name);
	let size;
	try {
		size = statSync(path).size;
	} catch (error) {
		return { file: name, error: error.code ?? String(error) };
	}
	const growth = GROWTH[extname(path).toLowerCase()];
	if (growth === undefined) return { file: name, mib: mib(size), placement: "unknown format: export Excel and others to CSV or Parquet first" };
	const [low, high] = growth.map((factor) => size * factor);
	const placement = high <= free / 4 ? "memory" : low > free ? "stream" : "memory if only the needed columns are loaded, else stream";
	return { file: name, mib: mib(size), loadedMib: [mib(low), mib(high)], placement };
});
const report = {
	freeMemoryGib: gib(free),
	totalMemoryGib: gib(totalmem()),
	quarterOfFreeGib: gib(free / 4),
	cores: availableParallelism(),
	freeDiskGib: { here: disk("."), temp: disk(tmpdir()) },
	files,
	duckdbWhenStreaming: `SET memory_limit = '${Math.max(1, Math.floor(gib(free) / 2))}GB'; SET temp_directory = '${tmpdir()}/duckdb_spill';`,
};
console.log(JSON.stringify(report, null, 1));
