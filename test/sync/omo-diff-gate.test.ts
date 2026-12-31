import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error the gate is plain JavaScript without type declarations
import { judgeRecord, TEMPLATE } from "../../scripts/omo-diff-gate.mjs";

const gate = fileURLToPath(new URL("../../scripts/omo-diff-gate.mjs", import.meta.url));

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-omo-gate-")));
  writeFileSync(join(dir, "numaru.log"), "numaru: 12 of 12 cases\n");
  writeFileSync(join(dir, "omo.log"), "omo: 9 of 12 cases\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Item = Record<string, unknown>;
const numaruOnly = (over: Item = {}): Item => ({ id: "still-figure", what: "a still PNG figure for documents, which OMO does not have", changedBy: "numaru", evidence: { numaru: [{ command: "bun test test/skills/figures-scenes.test.ts", exit: 0 }] }, choice: "numaru", reason: "its tests pass", ...over });
const bothChanged = (over: Item = {}): Item => ({
  id: "retry-limit",
  what: "numaru retries a failed fetch three times, OMO now five times",
  changedBy: "both",
  input: "the same twelve addresses, four of them failing",
  budget: "one run each, the same model, 60 seconds",
  criteria: { accuracy: "numaru", cost: "equal" },
  evidence: { numaru: [{ path: "numaru.log" }], omo: [{ path: "omo.log" }] },
  choice: "numaru",
  reason: "more cases right at the same cost",
  ...over,
});
const record = (items: Item[]) => ({ numaru: "2026.12.31-2 @ 2f47930", omo: { from: "374893ae", to: "5c0ffee1" }, items });
const texts = (value: unknown) => judgeRecord(value, dir).problems.map((problem: { id: string; text: string }) => `${problem.id}: ${problem.text}`);
function check(value: unknown, name = "record.json") {
  writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
  const done = spawnSync("node", [gate, "check", join(dir, name)], { encoding: "utf8" });
  return { code: done.status, error: done.stderr, value: done.stdout ? (JSON.parse(done.stdout) as { record: string; verdict: string; include: string[]; take: string[]; hold: string[]; ordinary: string[]; problems: unknown[] }) : undefined };
}

test("an update of what numaru has unchanged from OMO needs no record and has no place in one", () => {
  const missing = spawnSync("node", [gate, "check", join(dir, "none.json")], { encoding: "utf8" });
  expect(missing.status).toBe(2);
  expect(missing.stderr).toContain("a version that changes nothing of numaru's own needs none");
  expect(check(record([]))).toMatchObject({ code: 0, value: { verdict: "GO", include: [], take: [], hold: [], problems: [] } });
  const listed = check(record([{ id: "upstream", what: "OMO renamed a flag", changedBy: "omo" }, numaruOnly()]));
  expect(listed).toMatchObject({ code: 0, value: { verdict: "GO", include: ["still-figure"], ordinary: ["upstream"], problems: [] } });
  expect(texts(record([{ id: "x", what: "something", changedBy: "someone", choice: "numaru", reason: "r" }]))).toEqual(["x: changedBy: numaru (OMO did not touch it) or both"]);
});

test("what only numaru changed goes in on a test of its own, without any comparison, and waits when untested or failing", () => {
  expect(check(record([numaruOnly()]))).toMatchObject({ code: 0, value: { verdict: "GO", include: ["still-figure"], take: [], hold: [] } });
  expect(texts(record([numaruOnly({ evidence: { numaru: [{ path: "numaru.log" }] } })]))).toEqual([]);
  expect(texts(record([numaruOnly({ evidence: { numaru: [{ path: "package.json" }] } })]))).toEqual([]);
  expect(texts(record([numaruOnly({ evidence: { numaru: [{ note: "looked fine" }] } })]))).toEqual(["still-figure: evidence.numaru: no test that can be looked at again (a file or a command with its exit code). Untested, it waits on hold"]);
  expect(texts(record([numaruOnly({ evidence: undefined })]))).toHaveLength(1);
  expect(texts(record([numaruOnly({ evidence: { numaru: [{ command: "bun test", exit: 1 }] } })]))).toEqual(["still-figure: evidence.numaru: a test of this item failed; repair it or put the item on hold"]);
  expect(texts(record([numaruOnly({ evidence: { numaru: [{ path: "gone.log" }] } })]))).toEqual(["still-figure: evidence.numaru: evidence file gone.log is not there", expect.stringContaining("Untested, it waits on hold")]);
  expect(texts(record([numaruOnly({ choice: "omo" })]))).toEqual(["still-figure: choice: what only numaru changed goes in (numaru) or waits (hold); there is no other side to choose"]);
  expect(texts(record([numaruOnly({ choice: "hold", evidence: undefined, needs: "a run on Linux" })]))).toEqual([]);
  expect(texts(record([numaruOnly({ choice: "hold", evidence: undefined })]))).toEqual(["still-figure: needs: an item on hold names what is missing"]);
});

test("where both changed, either side can win, both can be combined, or the part waits; a mixed record names each once", () => {
  const omoWins = bothChanged({ id: "symlink-check", criteria: { safety: "omo", compatibility: "equal" }, evidence: { numaru: [{ command: "bun test test/guard", exit: 0 }], omo: [{ path: "omo.log" }] }, choice: "omo", reason: "OMO refuses a link out of the workspace that numaru follows", regression: "bun test test/guard" });
  const combined = bothChanged({ id: "contrast-floor", criteria: { accessibility: "omo", safety: "numaru" }, choice: "combine", reason: "OMO's threshold with numaru's refusal of unknown colors", regression: "bun test test/skills/measure.test.ts" });
  const waits = { id: "prompt-cache", what: "both changed how the system prompt is cached", changedBy: "both", choice: "hold", reason: "no run on the numaru side yet", needs: "the same ten turns on both, with the token counts" };
  const { code, value } = check(record([numaruOnly(), bothChanged(), omoWins, combined, waits]));
  expect(value).toEqual({ record: join(dir, "record.json"), verdict: "GO", include: ["still-figure", "retry-limit"], take: ["symlink-check", "contrast-floor"], hold: ["prompt-cache"], ordinary: [], problems: [] });
  expect(code).toBe(0);
});

test("a part both changed is not decided without evidence of both sides, the same input and budget, and a judged criterion", () => {
  for (const choice of ["numaru", "omo", "combine"]) {
    const criteria = { accuracy: choice === "combine" ? "omo" : choice };
    expect(texts(record([bothChanged({ choice, regression: "bun test", criteria, evidence: { numaru: [{ path: "numaru.log" }], omo: [{ note: "looked better in their README" }] } })]))).toEqual(["retry-limit: evidence.omo: nothing that can be looked at again (a file or a command with its exit code). Without evidence of both sides the choice is hold"]);
    expect(texts(record([bothChanged({ choice, regression: "bun test", criteria, evidence: { omo: [{ path: "omo.log" }] } })]))[0]).toContain("evidence.numaru: nothing that can be looked at again");
  }
  expect(texts(record([bothChanged({ input: "", budget: "<the one budget both sides had>" })]))).toEqual(["retry-limit: input: both sides get the same task or input; name it", "retry-limit: budget: both sides get the same budget; name it"]);
  expect(texts(record([bothChanged({ criteria: { accuracy: "unknown" } })]))).toEqual(["retry-limit: criteria: none is judged. Judge at least one, or put the item on hold"]);
  expect(texts(record([bothChanged({ criteria: { speed: "omo", accuracy: "better" } })]))).toEqual(["retry-limit: criteria.speed: the criteria are accuracy, safety, accessibility, cost, compatibility", "retry-limit: criteria.accuracy: one of numaru, omo, equal, unknown", expect.stringContaining("none is judged")]);
});

test("safety is not given up by a choice, whichever side holds it, and a choice does not contradict its own judgment", () => {
  const takesOmo = bothChanged({ choice: "omo", regression: "bun test", criteria: { cost: "omo", safety: "numaru" } });
  expect(texts(record([takesOmo]))).toEqual(["retry-limit: criteria.safety favours numaru, the choice is omo: that gives up safety. Combine the two or hold"]);
  expect(texts(record([bothChanged({ criteria: { cost: "numaru", safety: "omo" } })]))).toEqual(["retry-limit: criteria.safety favours omo, the choice is numaru: that gives up safety. Combine the two or hold"]);
  expect(texts(record([{ ...takesOmo, choice: "combine" }]))).toEqual([]);
  expect(texts(record([{ ...takesOmo, choice: "hold", needs: "a run that shows the cost with numaru's check kept" }]))).toEqual([]);

  expect(texts(record([bothChanged({ criteria: { accuracy: "omo", cost: "omo" } })]))).toEqual(["retry-limit: every judged criterion that takes a side favours omo, the choice is numaru"]);
  expect(texts(record([bothChanged({ choice: "omo", regression: "bun test", criteria: { accuracy: "numaru" } })]))).toEqual(["retry-limit: every judged criterion that takes a side favours numaru, the choice is omo"]);
  expect(texts(record([bothChanged({ choice: "omo", regression: "bun test", criteria: { accuracy: "equal" } })]))).toEqual([]);
  expect(texts(record([bothChanged({ criteria: { accuracy: "equal" } })]))).toEqual([]);
  expect(texts(record([bothChanged({ choice: "omo", criteria: { accuracy: "omo" } })]))).toEqual(["retry-limit: regression: what is taken from omo needs the test or check that guards what numaru had"]);
});

test("one bad item stops the record and is left out of what goes in; the others keep their verdict", () => {
  const bad = bothChanged({ id: "unjudged", choice: "omo", evidence: {}, regression: "bun test" });
  const { code, value, error } = check(record([numaruOnly(), bad]));
  expect(code).toBe(1);
  expect([value!.verdict, value!.include, value!.take]).toEqual(["STOP", ["still-figure"], []]);
  expect(error).toContain("on hold, that item alone stays out and the rest goes on");
  expect(check(record([numaruOnly(), { ...bad, choice: "hold", needs: "evidence of both sides" }]))).toMatchObject({ code: 0, value: { verdict: "GO", include: ["still-figure"], hold: ["unjudged"] } });
  expect(texts(record([numaruOnly(), numaruOnly()]))).toEqual(["still-figure: id: used twice"]);
  expect(texts(record([{ what: "no name", changedBy: "both", choice: "later" }]))).toEqual(["#1: id: a short name", "#1: choice: one of numaru, omo, combine, hold"]);
});

test("a broken record stops with exit 2, and the template is not a record until it is filled in", () => {
  expect(check("{ not json").code).toBe(2);
  expect(spawnSync("node", [gate], { encoding: "utf8" }).status).toBe(2);
  expect(spawnSync("node", [gate, "classify"], { encoding: "utf8" }).status).toBe(2);
  expect(texts([])).toEqual(["record: the record is one JSON object"]);
  expect(texts({ items: "none" })).toHaveLength(3);

  const printed = spawnSync("node", [gate, "template"], { encoding: "utf8" });
  expect(JSON.parse(printed.stdout)).toEqual(TEMPLATE);
  const unfilled = check(printed.stdout, "template.json");
  expect(unfilled.code).toBe(1);
  expect(unfilled.value!.problems.length).toBeGreaterThan(2);
});

function repository(commits: [subject: string, file: string][], name = "repo") {
  const repo = join(dir, name);
  const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" });
  mkdirSync(repo);
  git("init", "-q");
  for (const [subject, file] of [["Version 1.0.0-1", "package.json"], ...commits] as [string, string][]) {
    mkdirSync(join(repo, file, ".."), { recursive: true });
    appendFileSync(join(repo, file), `${subject}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", subject);
  }
  const short = (subject: string) => git("log", "--format=%h", `--grep=${subject}`, "-n", "1").stdout.trim();
  const gateIn = (...args: string[]) => {
    const done = spawnSync("node", [gate, ...args], { cwd: repo, encoding: "utf8" });
    return { code: done.status, error: done.stderr, value: JSON.parse(done.stdout) as { verdict: string; include?: string[]; commits: { since?: string; omo: number; numaru: number; other: number; uncommitted: string[] }; limits: string[]; problems: { id: string; text: string }[] } };
  };
  return { repo, short, gateIn };
}
/** A repository whose only change since the last version is a product file nobody committed. */
function repository2() {
  const made = repository([], "edited");
  mkdirSync(join(made.repo, "src", "core"), { recursive: true });
  writeFileSync(join(made.repo, "src", "core", "a file.ts"), "export {};\n");
  return made;
}
const ownItem = (commits: string[]) => ({ id: "still-figure", what: "a still PNG figure", changedBy: "numaru", commits, evidence: { numaru: [{ command: "bun test test/skills", exit: 0 }] }, choice: "numaru", reason: "its tests pass" });

test("a version of OMO's updates alone passes without a record, whatever it touches", () => {
  const { gateIn } = repository([
    ["bg_kill waits two seconds at most (L30-15)", "src/background/kill.ts"],
    ["The gh hint goes to the model once (O30-1 = H30-11)", "src/guard/gh.ts"],
    ["Version 1.0.0-2 and generated docs", "docs/SURFACE.md"],
    ["A flaky test waits for its child", "test/background/kill.test.ts"],
  ]);
  const { code, value } = gateIn("check", ".numaru/omo-diff/1.0.0-2.json", "--since-version", "1.0.0-2");
  expect(code).toBe(0);
  expect(value).toMatchObject({ record: null, verdict: "ORDINARY", commits: { omo: 2, numaru: 0, other: 2 }, problems: [] });
});

test("a commit of numaru's own stops the version while no record names it, alone or mixed with OMO's updates", () => {
  const { repo, short, gateIn } = repository([
    ["bg_kill waits two seconds at most (L30-15)", "src/background/kill.ts"],
    ["visualize: a still PNG figure for documents", "skills/visualize/references/figure.md"],
    ["Version 1.0.0-2", "package.json"],
  ]);
  const own = short("visualize: a still PNG figure");
  const file = ".numaru/omo-diff/1.0.0-2.json";
  const missing = gateIn("check", file, "--since-version", "1.0.0-2");
  expect(missing.code).toBe(1);
  expect(missing.value).toMatchObject({ record: null, verdict: "STOP", commits: { omo: 1, numaru: 1, other: 1 } });
  expect(missing.value.problems.map((problem) => problem.id)).toEqual([own]);
  expect(missing.error).toContain("1 commit(s) of numaru's own and no record");

  mkdirSync(join(repo, ".numaru", "omo-diff"), { recursive: true });
  const write = (items: unknown[]) => writeFileSync(join(repo, file), JSON.stringify(record(items as Item[])));
  write([ownItem(["0000000"])]);
  const unnamed = gateIn("check", file, "--since-version", "1.0.0-2");
  expect([unnamed.code, unnamed.value.verdict, unnamed.value.problems.map((problem) => problem.id)]).toEqual([1, "STOP", [own]]);

  write([ownItem([own])]);
  appendFileSync(join(repo, "src/background/kill.ts"), "an edit nobody committed\n");
  const named = gateIn("check", file, "--since-version", "1.0.0-2");
  expect([named.code, named.value.verdict, named.value.include, named.value.commits.omo]).toEqual([0, "GO", ["still-figure"], 1]);
  expect(named.value.limits.join(" ")).toContain("not committed");
  expect(named.value.limits.join(" ")).toContain("both changed");

  write([{ id: "from-omo", what: "an update whose commit forgot its row", changedBy: "omo", commits: [own] }]);
  expect(gateIn("check", file, "--since-version", "1.0.0-2").value.verdict).toBe("GO");
});

test("the version being made is told from the one before, however its commit words it, and a row counts only in brackets", () => {
  const { gateIn } = repository([
    ["Version 1.0.0-2: sessions may answer each other", "package.json"],
    ["visualize: a still figure, a follow-up to M30-9", "skills/visualize/SKILL.md"],
    ["Version 1.0.0-3: a still figure", "package.json"],
  ]);
  const { code, value } = gateIn("check", "none.json", "--since-version", "1.0.0-3");
  expect([code, value.verdict, value.commits]).toEqual([1, "STOP", { since: expect.any(String), omo: 0, numaru: 1, other: 1, uncommitted: [] }]);
  expect(value.problems[0]!.text).toContain('goes into an item with changedBy "omo"');
});

test("where the commits cannot be sorted, the gate says so instead of guessing", () => {
  const outside = spawnSync("node", [gate, "check", join(dir, "none.json"), "--since-version", "1.0.0-2"], { cwd: dir, encoding: "utf8" });
  expect(outside.status).toBe(0);
  expect(JSON.parse(outside.stdout)).toMatchObject({ verdict: "UNCLASSIFIED", limits: [expect.stringContaining("could not be sorted")] });
  const { gateIn } = repository([["visualize: a still figure", "skills/visualize/SKILL.md"]]);
  expect(gateIn("check", "none.json", "--since-version", "1.0.0-1").value.verdict).toBe("UNCLASSIFIED");
  expect(gateIn("classify", "--base", "HEAD~1").value.commits).toMatchObject([{ kind: "numaru", rows: [] }]);
  const edited = repository2();
  expect(edited.gateIn("check", "none.json", "--since-version", "1.0.0-2").value).toMatchObject({ verdict: "UNCLASSIFIED", commits: { numaru: 0, uncommitted: ["src/core/a file.ts"] }, limits: [expect.stringContaining("not committed")] });
});
