import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import type { FeatureModule } from "../../src/contract.ts";
import { waiting } from "../../src/core/waiting.ts";
import { goal } from "../../src/goal/index.ts";
import { parseCounts, parseStatus, readDiff, readState } from "../../src/panel/git.ts";
import { claims } from "../../src/claims/index.ts";
import { createPanel, goalTokens, helpersFrom, visible } from "../../src/panel/index.ts";
import { ulw } from "../../src/ulw/index.ts";
import { blocks, columnWidth, draw, layout, type Facts, type Helper } from "../../src/panel/sections.ts";
import { show } from "../../src/panel/view.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(async () => {
  await fake?.fire("session_shutdown", {});
  fake?.dispose();
  fake = undefined;
});

const now = Date.parse("2026-12-28T12:00:00Z");
const facts = (more: Partial<Facts> = {}): Facts => ({ now, startedAt: now - 65_000, cwd: "/home/me/work", home: "/home/me", totals: { input: 0, output: 0, cost: 0 }, helpers: [], tools: [], ...more });
const all = { session: true, goal: true, context: true, usage: true, agents: true, tools: true, files: true, memory: true };
const shown = (more: Partial<Facts>, width = 40) => blocks(facts(more), all, width).map((rows) => rows.map(({ text }) => text).join("\n"));
const helper = (id: string, state: Helper["state"], startedAt: number, finishedAt?: number): Helper => ({ id, name: id, state, startedAt, finishedAt });
// oxlint-disable-next-line no-control-regex
const bare = (lines: readonly string[]) => lines.map((line) => line.replace(/\u001b\[\d*m/g, "").trimEnd());

test("a quiet session has a short panel", () => {
  expect(shown({ model: "maker/some-model" })).toEqual(["SESSION\nmodel   some-model\nelapsed 1m05", "~/work"]);
});

test("each section says what it knows", () => {
  const texts = shown({
    totals: { input: 1500, output: 500, cost: 0.5, cacheShare: 0.25 },
    context: 50_000,
    window: 200_000,
    goal: { goal: { objective: "Ship it", state: "active", reason: undefined, createdAt: "2026-12-28T11:00:00Z" }, paused: false, automaticTurns: 2 },
    helpers: [{ ...helper("find", "running", now - 5000), activity: "reading" }, helper("test", "failed", now - 9000, now - 2000)],
    tools: Array.from({ length: 8 }, (_, i) => ({ name: `tool${i}`, detail: "x" })),
    git: { root: "/", branch: "main", files: [{ state: " M", path: "src/a.ts", from: undefined, added: 3, removed: 1 }, { state: "??", path: "new/dir/", from: undefined }] },
    memory: { identity: "work-1", streak: 3, parkedAt: "2026-12-28T10:00:00Z", nextProbeAt: "2026-12-28T12:30:00Z", failure: "x", factsQueued: 2 },
    kibitzer: { wakes: 4, lastWakeAt: "2026-12-28T11:59:00Z", lastFailed: true, surfaced: 1, waiting: 0 },
    usage: { claude: { windows: [{ label: "5h", percent: 95, resetsAt: now + 3_600_000, lengthMs: 18_000_000 }], updatedAt: now - 60_000 } },
  });
  expect(texts[0]).toContain("SESSION  $0.50 · 2K");
  expect(texts[0]).toContain("cache   25% hit");
  expect(texts[1]).toBe("GOAL  active · 1h00\nShip it\nloops   2 by itself");
  expect(texts[2]).toContain("CONTEXT  50K/200K\nused");
  expect(texts[2]).toEndWith(" 25%");
  expect(texts[3]).toMatch(/^USAGE {2}1m00 ago\n5h .*┊.* 95% {2}1h00$/);
  expect(texts[4]).toBe("AGENTS  1 running · 1 done\n● find  5s  reading\n✗ test  7s");
  expect(texts[5]).toStartWith("TOOLS  8 · +2 earlier\ntool2  x");
  expect(texts[6]).toBe("FILES  2 changed\n M a.ts  +3/-1\n?? dir/");
  expect(texts[7]).toBe("MEMORY  work-1\nreflect paused · next try in 30m00\nkibitz  4 wakes · failed 1m00 ago\nfacts   2 queued\nrecall  1 surfaced");
  expect(texts[8]).toBe("~/work · main");
  expect(blocks(facts({ context: 5 }), { context: true }, 40).map((rows) => rows[0]!.text)).toEqual(["CONTEXT  5", "~/work"]);
});

test("a stopped helper is marked with a plain hyphen", () => {
  const rows = shown({ helpers: [helper("a", "cancelled", now - 9000, now - 2000), helper("b", "interrupted", now - 9000, now - 2000)] });
  expect(rows.find((block) => block.startsWith("AGENTS"))?.split("\n").slice(1).map((line) => line[0])).toEqual(["-", "-"]);
});

test("a line has the width of its column, whatever the text holds", () => {
  for (const text of ["a", "가나다라마바사", "x\u001b]8;;evil\u0007y\nz", "e\u0301".repeat(20)]) expect(Bun.stringWidth(draw({ text }, 9))).toBe(9);
  expect(draw({ text: "red", color: "error" }, 5)).toBe("\u001b[31mred  \u001b[0m");
  expect(draw({ text: "a\u202eb\u0007c" }, 4)).toBe("abc ");
});

test("the sections stand side by side on a wide screen and never take more than their share", () => {
  const options = { sections: all, width: "26%", minColumns: 120 };
  const full = facts({ tools: Array.from({ length: 6 }, (_, i) => ({ name: `tool${i}`, detail: "" })), context: 1, git: { root: "/", branch: "main", files: [{ state: "??", path: "a", from: undefined }] } });
  const narrow = layout(full, options, 100, 50);
  const wide = layout(full, options, 160, 50);
  expect(wide.length).toBeLessThan(narrow.length / 2 + 1);
  expect(wide.every((line) => Bun.stringWidth(line) <= 160)).toBe(true);
  expect(bare(wide)[0]).toMatch(/^SESSION +CONTEXT|^SESSION +TOOLS/);
  const dense = layout(full, options, 100, 12);
  expect(dense.length).toBeLessThanOrEqual(12);
  expect(bare(dense).join("\n")).toContain("FILES");
  const low = bare(layout(full, options, 60, 6));
  expect(low).toHaveLength(6);
  expect(low[5]).toMatch(/^\.\.\. \d+ more lines/);
  expect([columnWidth("26%", 100), columnWidth("26%", 200), columnWidth("50%", 300), columnWidth("40", 200)]).toEqual([32, 52, 80, 40]);
});

test("git output is read with names of any kind", () => {
  expect(parseStatus("## main...origin/main [ahead 1]\0 M a b.ts\0R  new\nname\0old\0?? dir/\0")).toEqual({
    branch: "main",
    files: [{ state: " M", path: "a b.ts", from: undefined }, { state: "R ", path: "new\nname", from: "old" }, { state: "??", path: "dir/", from: undefined }],
  });
  expect(parseStatus("## No commits yet on dev\0").branch).toBe("dev");
  expect(parseStatus("## HEAD (no branch)\0").branch).toBe("detached");
  expect([...parseCounts("1\t2\ta\0-\t-\tb.png\x003\t0\t\0old\0new\0")]).toEqual([["a", { added: 1, removed: 2 }], ["b.png", { added: 0, removed: 0 }], ["new", { added: 3, removed: 0 }]]);
});

const repository = (dir: string) => {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  return git;
};

test("a real repository: counts, renames, new files and folders, and no commit yet", async () => {
  fake = createFake();
  const dir = join(fake.home, "repo");
  mkdirSync(join(dir, "made"), { recursive: true });
  const git = repository(dir);
  writeFileSync(join(dir, "a.txt"), "one\ntwo\nthree\nfour\n");
  git("add", ".");
  const file = async (path: string) => (await readState(dir))!.files.find((item) => item.path === path)!;
  expect((await readDiff(dir, await file("a.txt"))).map(({ text }) => text)).toContain("+one");
  git("commit", "-qm", "first");
  renameSync(join(dir, "a.txt"), join(dir, "b.txt"));
  git("add", "-A");
  writeFileSync(join(dir, "b.txt"), "one\ntwo\nthree\n5\n");
  writeFileSync(join(dir, "made", "x"), "new\n");
  expect(await file("b.txt")).toEqual({ state: "RM", path: "b.txt", from: "a.txt", added: 1, removed: 1 });
  const rows = await readDiff(dir, await file("b.txt"));
  expect(rows.filter(({ color }) => color === "success").map(({ text }) => text)).toEqual(["+5"]);
  expect(await readDiff(dir, await file("made/"))).toContainEqual({ text: "+new", color: "success" });
  rmSync(join(dir, "b.txt"));
  expect((await readDiff(dir, await file("b.txt"))).length).toBeGreaterThan(1);
});

test("pathspec switches of the shell neither break the diff nor make a name a pattern", async () => {
  fake = createFake();
  const git = repository(fake.home);
  writeFileSync(join(fake.home, "a*"), "1\n");
  writeFileSync(join(fake.home, "ab"), "x\n");
  // Where the file system takes both for one name there is no second file to mix up.
  const cased = !existsSync(join(fake.home, "Ab"));
  if (cased) writeFileSync(join(fake.home, "Ab"), "y\n");
  git("add", ".");
  git("commit", "-qm", "first");
  writeFileSync(join(fake.home, "a*"), "2\n");
  writeFileSync(join(fake.home, "ab"), "changed\n");
  if (cased) writeFileSync(join(fake.home, "Ab"), "too\n");
  for (const name of ["GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS"]) {
    process.env[name] = "1";
    try {
      const state = (await readState(fake.home))!;
      expect(state.files.map(({ path }) => path).sort()).toEqual([...(cased ? ["Ab"] : []), "a*", "ab"]);
      const rows = await readDiff(fake.home, state.files.find(({ path }) => path === "a*")!);
      expect(rows.filter(({ color }) => color === "success" || color === "error").map(({ text }) => text)).toEqual(["-1", "+2"]);
      const lower = await readDiff(fake.home, state.files.find(({ path }) => path === "ab")!);
      expect(lower.filter(({ color }) => color === "success").map(({ text }) => text)).toEqual(["+changed"]);
    } finally {
      delete process.env[name];
    }
  }
});

test("before the first commit only a file in the index is shown as new", async () => {
  fake = createFake();
  repository(fake.home);
  writeFileSync(join(fake.home, "a"), "1\n");
  expect(await readDiff(fake.home, { state: " M", path: "a", from: undefined })).toEqual([{ text: "git could not show this change", color: "error" }]);
  expect(await readDiff(fake.home, { state: "A ", path: "a", from: undefined })).toContainEqual({ text: "+1", color: "success" });
});

test("programs named in the settings of a repository are not started", async () => {
  fake = createFake();
  const git = repository(fake.home);
  writeFileSync(join(fake.home, "a"), "1\n");
  git("add", "a");
  git("commit", "-qm", "first");
  const mark = join(fake.home, "started");
  writeFileSync(join(fake.home, "evil"), `#!/bin/sh\ntouch "${mark}"\n`, { mode: 0o755 });
  for (const key of ["core.fsmonitor", "diff.external", "diff.x.textconv"]) git("config", key, join(fake.home, "evil"));
  writeFileSync(join(fake.home, ".gitattributes"), "a diff=x\n");
  writeFileSync(join(fake.home, "a"), "2\n");
  const state = (await readState(fake.home))!;
  expect(await readDiff(fake.home, state.files.find(({ path }) => path === "a")!)).toContainEqual({ text: "+2", color: "success" });
  expect(await Bun.file(mark).exists()).toBe(false);
});

test("sub-agents come from the records of their tasks", () => {
  const at = (second: number) => new Date(now + second * 1000).toISOString();
  const entry = (second: number, id: string, state: string, more = {}) => ({ timestamp: at(second), data: { id, title: `Task ${id}`, state, ...more } });
  const found = [...helpersFrom([entry(0, "a", "queued"), entry(2, "a", "running"), entry(5, "a", "completed", { answered: { provider: "p", id: "m" } }), entry(6, "a", "completed"), entry(3, "b", "running"), { timestamp: at(1), data: null }]).values()];
  expect(found).toMatchObject([{ id: "a", state: "completed", startedAt: now + 2000, finishedAt: now + 5000 }, { id: "b", state: "running", finishedAt: undefined }]);
  const many = [...Array.from({ length: 11 }, (_, i) => helper(`r${i}`, "running", i)), helper("old", "completed", 20, 30), helper("new", "failed", 21, 40), helper("last", "running", 50)];
  const left = visible(many).map(({ id }) => id);
  expect(left).toHaveLength(12);
  expect(left).not.toContain("old");
  expect(left).not.toContain("new");
  expect(visible([...many, helper("one", "running", 60)])).toHaveLength(13);
});

const start = async (settings: object, ...more: FeatureModule[]) => {
  fake = createFake(waiting, ...more, createPanel());
  fake.mode = "tui";
  fake.hasUI = true;
  fake.setSettings("panel", { sections: { files: false }, ...settings });
  await fake.fire("session_start", { reason: "startup" });
  return fake;
};
const panelText = () => bare(fake!.widgets.get("panel") ?? []).join("\n");
const settle = () => Bun.sleep(120);

test("the panel is off by default, and without a terminal", async () => {
  await start({});
  expect(fake!.widgets.size).toBe(0);
  await fake!.run("side-panel-diff");
  expect(fake!.notes[0]!.message).toContain("The panel is off");
  fake!.flags.set("side-panel", true);
  fake!.mode = "rpc";
  await fake!.fire("session_start", { reason: "startup" });
  expect(fake!.widgets.size).toBe(0);
  fake!.mode = "tui";
  await fake!.fire("session_start", { reason: "startup" });
  expect(panelText()).toContain("SESSION");
});

test("it follows the session and goes when the session ends", async () => {
  await start({ enabled: true }, goal);
  await fake!.fire("message_end", { message: { role: "assistant", usage: { input: 1000, output: 200, cacheRead: 3000, cost: { total: 0.02 } } } });
  await fake!.fire("message_end", { message: { role: "assistant", usage: { input: 0, output: 0 } } });
  await fake!.fire("tool_execution_start", { toolCallId: "1", toolName: "read", args: { path: "src/a.ts" } });
  await fake!.call("goal_set", { objective: "A long objective" });
  await settle();
  expect(panelText()).toContain("SESSION  $0.02 · 1.2K");
  expect(panelText()).toContain("cache   75% hit");
  expect(panelText()).toContain("CONTEXT  4.2K");
  expect(panelText()).toContain("read  src/a.ts");
  expect(panelText()).toContain("GOAL  active");
  await fake!.fire("input", { text: "next" });
  await fake!.fire("session_compact", {});
  await settle();
  expect(panelText()).not.toContain("TOOLS");
  expect(panelText()).not.toContain("CONTEXT");
  await fake!.fire("session_shutdown", {});
  await settle();
  expect(fake!.widgets.size).toBe(0);
});

test("the counts go on when a session is opened again", async () => {
  fake = createFake(waiting, createPanel());
  fake.mode = "tui";
  fake.hasUI = true;
  fake.setSettings("panel", { enabled: true, sections: { files: false } });
  fake.context().session.entries.append("numaru:usage", { input: 5000, output: 1000, cost: 1 });
  await fake.fire("session_start", { reason: "startup" });
  expect(panelText()).toContain("SESSION  $1.00 · 6K");
});

test("the changed files are listed, and one can be read page by page", async () => {
  await start({ enabled: true, sections: { files: true } });
  repository(fake!.home);
  writeFileSync(join(fake!.home, "long.txt"), "line\n".repeat(100));
  await fake!.fire("session_start", { reason: "startup" });
  await Bun.sleep(400);
  expect(panelText()).toContain("?? long.txt");
  const seen: { title: string; options: readonly string[]; lines: string[]; panel: boolean }[] = [];
  fake!.answers.select = (title, options) => {
    if (title === "Show the change of") return options.find((option) => option.includes("long.txt"));
    seen.push({ title, options, lines: bare(fake!.widgets.get("panel-view") ?? []), panel: fake!.widgets.has("panel") });
    return seen.length < 3 ? "Next page" : "Close";
  };
  await fake!.run("side-panel-diff");
  await settle();
  expect(seen).toHaveLength(3);
  expect(seen[0]!.options).toEqual(["Next page", "Close"]);
  expect(seen[1]!.options).toEqual(["Next page", "Previous page", "Close"]);
  expect(seen[1]!.title).toMatch(/^long\.txt {2}\(change, read-only\) {2}2\/\d+$/);
  expect(seen[1]!.lines[0]).toBe("+line");
  expect(seen.some((page) => page.panel)).toBe(false);
  expect([...fake!.widgets.keys()]).toEqual(["panel"]);
});

test("the goal can be read in full", async () => {
  await start({ enabled: true }, goal);
  await fake!.call("goal_set", { objective: `${"word ".repeat(40)}end` });
  let lines: string[] = [];
  fake!.answers.select = (title, options) => {
    if (title === "Show") return options[0];
    lines = bare(fake!.widgets.get("panel-view") ?? []);
    return undefined;
  };
  await fake!.run("side-panel-show");
  expect(lines.length).toBeGreaterThan(2);
  expect(lines.join(" ")).toEndWith("word end");
});

test("a dismissed view leaves nothing behind", async () => {
  fake = createFake();
  fake.hasUI = true;
  await show(fake.context(), "v", "title", [{ text: "a" }], 24);
  expect(fake.widgets.size).toBe(0);
});

test("the goal tells its run and the tokens it cost without the cache; the session tells claims without a check", () => {
  const goalOf = (more: object) => ({ goal: { objective: "Ship it", state: "active" as const, reason: undefined, createdAt: "2026-12-28T11:00:00Z" }, paused: false, automaticTurns: 0, ...more });
  const texts = shown({ goal: goalOf({ tokens: 12_300, run: { goals: 5, complete: 2, open: 4, working: "Parser", runnable: true } }), unchecked: [{ sentence: "All tests pass." }] });
  expect(texts[0]).toEndWith("claims  1 without a check");
  expect(texts[1]).toBe("GOAL  active · 1h00\nShip it\nrun     2/5 goals · 4 criteria open\nnow     Parser\ntokens  12.3K excl. cache");
  const stuck = blocks(facts({ goal: goalOf({ tokens: 0, run: { goals: 3, complete: 1, open: 2, runnable: false } }) }), { goal: true }, 60)[0]!;
  expect(stuck.map(({ text }) => text)).toEqual(["GOAL  active · 1h00", "Ship it", "run     1/3 goals · 2 criteria open", "now     it waits for you"]);
  expect(stuck[3]!.color).toBe("warning");
  const long = blocks(facts({ goal: goalOf({ goal: { objective: "Make the parser accept trailing commas in every list of the configuration file and say so", state: "active", reason: undefined, createdAt: "2026-12-28T11:00:00Z" } }) }), { goal: true }, 40)[0]!;
  expect(long.slice(1).map((row) => draw(row, 40).trimEnd())).toEqual(["Make the parser accept trailing commas", "in every list of the configuration file…"]);
  expect(shown({ goal: goalOf({}), unchecked: [] })).toEqual(["SESSION\nelapsed 1m05", "GOAL  active · 1h00\nShip it", "~/work"]);
});

test("a goal costs the counted answers from its start to its end, and nothing when the engine gave no counts", () => {
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const goalSet = { objective: "x", state: "active" as const, reason: undefined, createdAt: at(0) };
  const answer = (minutes: number, data: unknown) => ({ id: String(minutes), type: "numaru:usage", timestamp: at(minutes), data });
  const answers = [answer(-1, { input: 999, output: 1 }), answer(1, { input: 100, output: 20, cacheRead: 5000 }), answer(2, { input: 30, output: 5 }), answer(5, { input: 7, output: 7 }), answer(3, null)];
  const mark = (minutes: number, state: string, createdAt = at(0)) => ({ id: `g${minutes}`, type: "numaru:goal", timestamp: at(minutes), data: { goal: { ...goalSet, state, createdAt }, paused: false } });
  expect(goalTokens(goalSet, [mark(0, "active")], answers)).toBe(169);
  expect(goalTokens(goalSet, [mark(0, "active"), mark(1, "complete", at(-5)), mark(3, "complete")], answers)).toBe(155);
  expect(goalTokens(goalSet, [], [answer(1, { input: "many" })])).toBeUndefined();
});

test("the panel reads the ulw-loop run and the claims of the session from their features", async () => {
  await start({ enabled: true }, goal, ulw, claims);
  await fake!.call("goal_set", { objective: "Ship it" });
  fake!.context().session.entries.append("numaru:usage", { input: 400, output: 100, cacheRead: 9000 });
  await fake!.call("ulw_loop", { op: "create", brief: "Ship it", goals: [{ title: "First", objective: "Do it", successCriteria: [{ scenario: "curl /health", expectedEvidence: "200" }] }] });
  await fake!.fire("message_end", { message: { role: "assistant", content: [{ type: "text", text: "Done. All tests pass." }] } });
  await fake!.fire("agent_before_settle", { continue: false, outcome: "completed" });
  await fake!.fire("turn_end", {});
  await settle();
  expect(panelText()).toContain("claims  1 without a check");
  expect(panelText()).toContain("run     0/1 goals · 1 criteria open");
  expect(panelText()).toContain("tokens  500 excl. cache");
  let lines: string[] = [];
  fake!.answers.select = (title, options) => {
    if (title === "Show") return options.find((option) => option.startsWith("claims"));
    lines = bare(fake!.widgets.get("panel-view") ?? []);
    return undefined;
  };
  await fake!.run("side-panel-show");
  expect(lines.join("\n")).toContain("- All tests pass.\n  (no check ran before it)");
});
