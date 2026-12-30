import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../../skills/ulw-research/scripts/faithful.mjs");
let dir: string;
const write = (file: string, body: string) => writeFileSync(join(dir, file), body);
const read = (file: string) => readFileSync(join(dir, file), "utf8");
function run(...args: string[]) {
  const result = spawnSync("node", [cli, ...args], { cwd: dir, encoding: "utf8" });
  return { code: result.status, text: result.stdout + result.stderr };
}
function ok(...args: string[]) {
  const result = run(...args);
  expect(result, result.text).toMatchObject({ code: 0 });
  return result.text;
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "research-integrity-"));
  mkdirSync(join(dir, "task"));
  write("task/brief.md", `## Faithful to
as of: today (default)
sources allowed: any (default)
own calculations: allowed (default)
read against the sources: no (default)
languages: en (default)
identifier classes: none (default)
fallback: quote (default)
`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const capture = "The share reached 42%.";
const when = "2025-02-01T09:00:00Z";
function measure() {
  write("sample.txt", capture);
  ok("keep", "task", "sample.txt", "--observed-at", when);
  ok("fact", "add", "task", "--source", "S1", "--label", "share", "--find", "reached");
}
const verify = ["fact", "verify", "task", "out.html"];

test("claim links enforce risk and section even without numbers or a ledger", () => {
  write("sample.txt", capture);
  ok("keep", "task", "sample.txt");
  const table = `| claim_id | statement | risk tier | status |
|---|---|---|---|
| C1 | Increased | high | supported |
| C2 | Decreased | normal | refuted |`;
  write("task/claims.md", table);
  ok("claims", "index", "task");
  const body = '<p data-claim="C1">Increased.</p><h2>Contradictions</h2><p data-claim="C2">Decreased.</p>';
  write("out.html", body);
  expect(run("handover", "task", "out.html", "--unread", "quick").text).toContain("claim_status_invalid");
  write("task/claims.md", table + "\n## Verified claims\n- C1: Increased");
  ok("claims", "index", "task");
  ok(...verify);
  write("out.html", body.replace("Contradictions", "Results"));
  expect(run(...verify).text).toContain("claim_status_invalid");
  write("out.html", body.replace("C2", "C7"));
  expect(run(...verify).code).toBe(1);
});

test("chart labels, ticks and the data file must agree independently", () => {
  measure();
  ok("fact", "export", "task", "--out", "plot.csv");
  const chart = '<figure data-chart-source="plot.csv"><svg><g data-tick-min="0" data-tick-step="5" data-tick-max="50"><text>25</text></g><text>42%</text></svg></figure>';
  write("out.html", chart);
  ok(...verify);
  for (const invalid of [chart.replace("25", "26"), chart.replace("42%", "43%"), chart.replace("data-chart-source", "title")]) {
    write("out.html", invalid);
    expect(run(...verify).text).toContain("chart_value_untraceable");
  }
  write("out.html", chart);
  write("plot.csv", read("plot.csv").replace("42", "43"));
  expect(run(...verify).code).toBe(1);
});

test("collection time is validated, pinned and checked against a derivation window", () => {
  write("sample.txt", capture);
  expect(run("keep", "task", "sample.txt", "--observed-at", "yesterday").code).not.toBe(0);
  measure();
  const derive = ["fact", "derive", "task", "--label", "double", "--formula", "F1 * 2", "--unit", "%", "--window-start", "2025-02-02T00:00:00Z", "--window-end", "2025-02-03T00:00:00Z"];
  expect(run(...derive).text).toContain("snapshot_mismatch");
  const meta = "task/sources/S1/meta.json";
  write(meta, read(meta).replace("09:00", "10:00"));
  write("src.html", "{{F1:share}}");
  expect(run("fact", "fill", "task", "src.html", "--out", "out.html").text).toContain("snapshot_hash_mismatch");
});

test("only explicit refresh relocates exact unique anchors; duplicate or lost text stays blocked", () => {
  measure();
  ok("fact", "quote", "task", "--source", "S1", "--label", "said", "--match", "share");
  write("src.html", "<p>{{Q1:said}} {{F1:share}}</p>");
  ok("fact", "fill", "task", "src.html", "--out", "out.html");
  write("sample.txt", "新\n" + capture);
  ok("source", "refresh", "task", "S1", "sample.txt");
  expect(ok(...verify)).toContain("relocated");
  for (const body of [capture + "\n" + capture, capture.replace("42", "44")]) {
    write("sample.txt", body);
    expect(run("source", "refresh", "task", "S1", "sample.txt").code).toBe(1);
    expect(run(...verify).text).toContain("snapshot_hash_mismatch");
  }
});

function decide(count: number, where: string, code = "layout", bytes = 512) {
  const defects = Array.from({ length: count }, (_, i) => ({ severity: "minor", code, location: where + i }));
  write("gate.json", JSON.stringify({ defects }));
  const result = run("repair", "decide", "task", "--defects", "gate.json", "--artifact-bytes", String(bytes), "--renders", "1");
  expect(result.code, result.text).not.toBe(2);
  return { ...JSON.parse(result.text), exit: result.code };
}
test("repair persists three grants, then stops even on improving counts", () => {
  for (const count of [4, 3, 2]) expect(decide(count, "p").action).toBe("repair");
  expect(decide(1, "p")).toMatchObject({ action: "deliver", reason: "max_attempts", exit: 0 });
});
test("two stalls stop; no usable artifact blocks", () => {
  decide(1, "a");
  decide(1, "b");
  expect(decide(2, "c", "layout", 511)).toMatchObject({ action: "block", reason: "plateau", exit: 1 });
});
test("a returning integrity defect beats a plateau even if marked minor", () => {
  decide(1, "a", "value_mismatch");
  decide(1, "b");
  expect(decide(1, "a", "value_mismatch")).toMatchObject({ action: "block", reason: "oscillation", exit: 1 });
});
test("elapsed wall time survives restart", () => {
  decide(2, "a");
  const file = "task/repair-state.json";
  const state = JSON.parse(read(file));
  write(file, JSON.stringify({ ...state, startedAt: Date.now() - 900000 }));
  expect(decide(1, "b")).toMatchObject({ reason: "wall_clock", action: "deliver" });
});
