#!/usr/bin/env node
// The whole unit suite: 0 failed. Skipped tests must equal the count listed in docs/SKIPPED-TESTS.md.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBunTotals } from "./checklist/lib.mjs";
import { finish, repoRoot, run } from "./lib/run.mjs";

const result = run("bun", ["test", "--timeout", "20000", "./test/"]);
const totals = parseBunTotals(result.output);
const doc = join(repoRoot, "docs", "SKIPPED-TESTS.md");
const listed = existsSync(doc) ? Number(/^건너뛴 시험: (\d+)/m.exec(readFileSync(doc, "utf8"))?.[1] ?? "NaN") : Number.NaN;
const problems = [];
if (result.code !== 0) problems.push(`bun test exit ${result.code}\n${result.output.slice(-2000)}`);
if (totals.pass === 0) problems.push("no test ran");
if (totals.fail > 0) problems.push(`${totals.fail} failed`);
if (Number.isNaN(listed)) problems.push("docs/SKIPPED-TESTS.md is missing or has no '건너뛴 시험: <n>' line");
else if (totals.skip + totals.todo !== listed) problems.push(`${totals.skip + totals.todo} skipped but docs/SKIPPED-TESTS.md lists ${listed}`);
finish("check-tests", problems, JSON.stringify(totals));
