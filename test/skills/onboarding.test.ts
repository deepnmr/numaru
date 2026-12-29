import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const skill = fileURLToPath(new URL("../../skills/onboarding/", import.meta.url));
const node = Bun.which("node")!;

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-onboarding-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(script: string, args: string[], cwd = dir, env: Record<string, string> = {}) {
  const done = spawnSync(node, [join(skill, "scripts", script), ...args], { encoding: "utf8", cwd, env: { ...process.env, HOME: join(dir, "home"), ...env } });
  return { code: done.status, error: done.stderr, value: done.stdout.startsWith("{") ? JSON.parse(done.stdout) : undefined };
}
function file(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}
const lines = (...rows: unknown[]) => rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n");
const usage = (input: number, output: number, cacheRead: number, cacheWrite: number) => ({ input, output, cacheRead, cacheWrite });
const answer = (timestamp: string, used: ReturnType<typeof usage>, more: Record<string, string> = {}) => ({ type: "message", timestamp, message: { role: "assistant", ...more, usage: used } });

function sessions() {
  const logs = join(dir, "logs");
  file(
    join(logs, "2026-01-01T00-00-00-000Z_a.jsonl"),
    lines(
      { type: "session", version: 3, id: "a", timestamp: "2026-01-01T00:00:00.000Z" },
      answer("2026-01-01T00:00:01.000Z", usage(200_000, 10_000, 800_000, 0)),
      { type: "model_change", provider: "acme", modelId: "m-main", timestamp: "2026-01-01T00:00:02.000Z" },
      answer("2026-01-01T00:00:03.000Z", usage(100_000, 50_000, 0, 40_000), { provider: "corp", model: "m-two" }),
      { type: "model_change", provider: "corp", modelId: "m-two", timestamp: "yesterday-ish" },
      answer("2026-01-01T00:00:04.000Z", usage(0, 20_000, 100_000, 0)),
      "not json at all",
    ),
  );
  file(join(logs, "2026-01-02T00-00-00-000Z_b.jsonl"), lines(answer("2026-01-02T00:00:01.000Z", usage(10_000, 1_000, 90_000, 0), { provider: "nobody", model: "m-shared" })));
  file(join(logs, "old/2026-01-03T00-00-00-000Z_c.jsonl"), lines({ type: "model_change", provider: "corp", modelId: "m-partial" }, answer("2026-01-03T00:00:01.000Z", usage(1_000, 1_000, 1_000, 1_000))));
  file(join(logs, "2026-01-04T00-00-00-000Z_d.jsonl"), lines({ type: "model_change", provider: "acme", modelId: "m-main" }, answer("2026-01-04T00:00:01.000Z", usage(0, 5_000, 0, 0))));
  file(join(logs, "2026-01-05T00-00-00-000Z_e.jsonl"), lines(answer("2026-01-05T00:00:01.000Z", usage(9_000, 9_000, 9_000, 9_000))));
  const prices = file(
    join(dir, "prices.json"),
    JSON.stringify({
      zeta: { models: { "m-shared": { cost: { input: 8, output: 40, cache_read: 0.8, cache_write: 10 } } } },
      acme: { models: { "m-main": { cost: { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25 } } } },
      beta: { models: { "m-shared": { cost: { input: 2, output: 8, cache_read: 0.2, cache_write: 2.5 } } } },
      corp: { models: { "m-two": { cost: { input: 1, output: 4, cache_read: 0.1, cache_write: 1.25 } }, "m-partial": { cost: { input: 1, output: 4, cache_read: 0.1 } } } },
    }),
  );
  return { logs, prices };
}

test("the saving is computed message by message with the model of each, and rounded only at the end", () => {
  const { logs, prices } = sessions();
  const done = run("savings.mjs", [logs, "--prices", prices]);
  expect(done.error).toBe("");
  expect(done.value).toEqual({
    pricing: prices,
    estimate: true,
    sessions: { read: 5, counted: 2, insufficient: 1, zeroInput: 2 },
    skippedLines: { malformedTimestamp: 1, unreadable: 1 },
    input: 310_000,
    cacheRead: 990_000,
    cacheWrite: 40_000,
    output: 81_000,
    cacheRatePct: 73.88,
    actualCost: 2.6,
    baselineCost: 6.81,
    savings: 4.21,
    byModel: [
      { provider: "acme", model: "m-main", pricedAs: "acme/m-main", input: 200_000, cacheRead: 900_000, cacheWrite: 0, output: 30_000, sessions: 1, actualCost: 2.2, savings: 4.05 },
      { provider: "nobody", model: "m-shared", pricedAs: "beta/m-shared", input: 10_000, cacheRead: 90_000, cacheWrite: 0, output: 1_000, sessions: 1, actualCost: 0.05, savings: 0.16 },
      { provider: "corp", model: "m-two", pricedAs: "corp/m-two", input: 100_000, cacheRead: 0, cacheWrite: 40_000, output: 50_000, sessions: 1, actualCost: 0.35, savings: 0 },
    ],
  });
});

test("without prices every session with input is insufficient, and the default folders are the pi-format homes", () => {
  const { logs } = sessions();
  expect(run("savings.mjs", [logs, "--offline"]).value).toMatchObject({ pricing: "unavailable", sessions: { counted: 0, insufficient: 3, zeroInput: 2 }, savings: 0, cacheRatePct: 0, byModel: [] });
  file(join(dir, "home/.numaru/agent/sessions/--w--/2026-02-01_x.jsonl"), lines({ type: "model_change", provider: "acme", modelId: "m-main" }, answer("2026-02-01T00:00:00.000Z", usage(1, 1, 1, 1))));
  file(join(dir, "home/.gjc/agent/sessions/--w--/2026-02-02_y.jsonl"), lines(answer("2026-02-02T00:00:00.000Z", usage(1, 1, 1, 1), { provider: "acme", model: "m-main" })));
  file(join(dir, "home/.claude/projects/p/z.jsonl"), lines(answer("2026-02-03T00:00:00.000Z", usage(1, 1, 1, 1), { provider: "acme", model: "m-main" })));
  expect(run("savings.mjs", ["--prices", join(dir, "prices.json")]).value).toMatchObject({ sessions: { read: 2, counted: 2 } });
  expect(run("savings.mjs", ["--nothing"])).toMatchObject({ code: 2, value: undefined });
});

function git(cwd: string, ...args: string[]) {
  const done = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  expect(done.status).toBe(0);
}
const source = (path: string, count: number, lineCount = 10) => {
  for (let index = 0; index < count; index++) file(join(path, `f${index}.ts`), "export const x = 1;\n".repeat(lineCount));
};

test("the offer of AGENTS.md is made only where the advisor of numaru would make it", () => {
  const eligible = (cwd: string, env: Record<string, string> = {}) => run("eligible.mjs", [], cwd, env).value;
  const outside = join(dir, "plain");
  mkdirSync(outside);
  expect(eligible(outside, { GIT_CEILING_DIRECTORIES: dir })).toEqual({ eligible: false, gate: "repository", root: null });

  const repo = join(dir, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  source(join(repo, "small"), 3);
  source(join(repo, "node_modules/pkg"), 20);
  source(join(repo, "a/b/c/d"), 20);
  expect(eligible(repo)).toMatchObject({ eligible: false, gate: "candidates", candidates: 0 });

  source(join(repo, "src"), 8);
  file(join(repo, "lib/one/big.py"), "x = 1\n".repeat(499));
  expect(eligible(repo)).toMatchObject({ eligible: true, gate: null, root: repo, candidates: 2, covered: 0, missingRatio: 1, advisorOff: false });
  file(join(repo, "src/AGENTS.md"), "# src\n");
  expect(eligible(repo)).toMatchObject({ eligible: true, candidates: 2, covered: 1, missingRatio: 0.5 });
  file(join(repo, "lib/AGENTS.md"), "# lib\n");
  expect(eligible(repo)).toMatchObject({ eligible: false, gate: "coverage", covered: 2, missingRatio: 0 });

  rmSync(join(repo, "lib/AGENTS.md"));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  file(join(dir, "home/.numaru/init-deep-advisor/everywhere.json"), JSON.stringify({ off: true }));
  expect(eligible(repo)).toMatchObject({ eligible: false, gate: "advisor-off", advisorOff: true });
});

test("the procedure keeps its order, its offers and its silence", () => {
  const text = readFileSync(join(skill, "SKILL.md"), "utf8");
  const headings = [...text.matchAll(/^## (\d)\. /gm)].map((match) => Number(match[1]));
  expect(headings).toEqual([1, 2, 3, 4, 5, 6]);
  expect(text).not.toMatch(/token cost warning|may use tokens|this may cost|warning.*token/i);
  for (const promise of ["**wait for a yes**", "**Not eligible: say nothing about it.**", "exactly one line of method", "coding-agent-sessions", "init-deep"]) expect(text).toContain(promise);
  // Memory waits for the person: no lane may tell the model to write as it goes.
  for (const promise of ["**Nothing goes into memory before they chose it**", "numbered list", "no memory tool before the answer", "The short way".toLowerCase()]) expect(text).toContain(promise);
  expect(text).not.toMatch(/write it at once|as you go|record (that|every|the)/i);
  const memory = readFileSync(join(skill, "references", "memory.md"), "utf8");
  expect(memory).toContain("confidence: low");
  expect(memory).toContain("## Seed");
  expect(readFileSync(join(skill, "references", "savings.md"), "utf8")).toContain("Math.round(value * 100) / 100");
});
