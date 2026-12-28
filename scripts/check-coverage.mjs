#!/usr/bin/env node
// node scripts/check-coverage.mjs <percent>: line coverage of src/ from the unit suite must be at least <percent>.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finish, run } from "./lib/run.mjs";

const wanted = Number(process.argv[2] ?? "85");
const dir = mkdtempSync(join(tmpdir(), "numaru-coverage-"));
const problems = [];
let detail = "";
try {
	const result = run("bun", ["test", "--timeout", "20000", "--coverage", "--coverage-reporter=lcov", `--coverage-dir=${dir}`, "./test/"]);
	if (result.code !== 0) problems.push(`bun test exit ${result.code}`);
	const report = readFileSync(join(dir, "lcov.info"), "utf8");
	let found = 0;
	let hit = 0;
	const low = [];
	for (const record of report.split("end_of_record")) {
		const file = /^SF:(.*)$/m.exec(record)?.[1] ?? "";
		if (!/(^|\/)src\//.test(file)) continue;
		const lf = Number(/^LF:(\d+)$/m.exec(record)?.[1] ?? "0");
		const lh = Number(/^LH:(\d+)$/m.exec(record)?.[1] ?? "0");
		found += lf;
		hit += lh;
		if (lf > 0 && (lh / lf) * 100 < wanted) low.push(`${file} ${((lh / lf) * 100).toFixed(1)}%`);
	}
	const percent = found === 0 ? 0 : (hit / found) * 100;
	detail = `${percent.toFixed(2)}% of ${found} lines in src`;
	if (found === 0) problems.push("no src lines in the coverage report");
	else if (percent < wanted) problems.push(`line coverage ${percent.toFixed(2)}% is below ${wanted}%; lowest files: ${low.slice(0, 12).join(", ")}`);
} catch (error) {
	problems.push(String(error));
} finally {
	rmSync(dir, { recursive: true, force: true });
}
finish("check-coverage", problems, detail);
