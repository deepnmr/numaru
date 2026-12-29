import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { goal } from "../../src/goal/index.ts";
import type { GoalService, TodoService, WaitingService } from "../../src/services.ts";
import { skills } from "../../src/skills/index.ts";
import { todo } from "../../src/todo/index.ts";
import { finished, ulw } from "../../src/ulw/index.ts";
import { readRequest } from "../../src/ulw/keywords.ts";
import type { LoopGoal } from "../../src/ulw/loop.ts";
import { readChecklist } from "../../src/ulw/work.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

const put = (path: string, body: string) => {
  const full = join(fake.home, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body);
};
function world() {
  fake = createFake(waiting, todo, skills, goal, ulw);
  for (const name of ["ultrawork", "ulw-loop", "mass-ulw"])
    put(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: The ${name} workflow\n---\nRULES OF ${name}`);
}
const say = (words: string, more: object = {}) => fake.fire("input", { text: words, source: "interactive", ...more });
const answer = [{ role: "assistant", stopReason: "stop", content: [] }];
async function settle(messages: unknown[] = answer, aborted = false) {
  await fake.fire("agent_end", { messages });
  await fake.fire("agent_settled", { aborted });
}
// The answers are read field by field below; their shape is what the assertions check.
async function loop(op: string, args: Record<string, unknown> = {}) {
  const result = await fake.call("ulw_loop", { op, ...args });
  return result.isError
    ? { error: text(result) }
    : // oxlint-disable-next-line typescript/no-explicit-any
      (JSON.parse(text(result)) as { error?: undefined; result: Record<string, any>; nextActions: string[]; warnings: string[] });
}
const good = async (op: string, args: Record<string, unknown> = {}) => {
  const value = await loop(op, args);
  if (value.error !== undefined) throw new Error(value.error);
  return value;
};
const one = [{ scenario: "curl /health", expectedEvidence: "200 in health.log" }];
const twoGoals = {
  brief: "Ship it",
  goals: [
    { title: "First", objective: "Do the first", successCriteria: [...one, { ...one[0], userModel: "regression", essential: false }] },
    { title: "Second", objective: "Do the second", successCriteria: one },
  ],
};

test("plain words ask for ultrawork; mentions, quotes, paths and prohibitions do not", () => {
  for (const yes of ["ulw fix the login", "이거 ulw로 해줘", "ULTRAWORK please", "ulw-loop", "Do not use tmux, but ulw the fix", "fix it, ulw."])
    expect([yes, readRequest(yes).ultrawork]).toEqual([yes, true]);
  for (const no of [
    "ulwfoo", "ulw_helper", "mass-ulw-refactor", "see ulw-plan.md", "ls .numaru/ulw/x", "run `ulw` now", "he said \"ulw\"",
    "> ulw", "```\nulw\n```", "[REPORT] ulw done", "Do not use ulw here", "ulw 쓰지 마", "https://x.dev/?q=ulw", "/skill:ultrawork go",
  ])
    expect([no, readRequest(no).ultrawork]).toEqual([no, false]);
  expect(readRequest("mass ulw-loop this").workflows).toEqual(["mass-ulw", "ulw-loop"]);
  expect(readRequest("mulw research").workflows).toEqual(["mass-ulw", "ulw-research"]);
  expect(readRequest("/skill:ulw-plan the ulw thing")).toEqual({ ultrawork: true, holdsRules: false, workflows: [] });
});

const nothing = { ultrawork: false, holdsRules: false, workflows: [] };
test("ruling ultrawork out, naming it in single quotes or passing a report on is no request", () => {
  for (const no of [
    "avoid ulw for this", "no ulw please, just answer", "not an ulw task", "instead of ulw, answer briefly", "skip ulw-loop here",
    "work without using ulw-loop", "don't ulw this", "never ultrawork", "no ulw, ulw-loop or mass-ulw", "skip mulw", "avoid mass ulw / ulw research",
    "[lead via coordinator -> lane, PR#1] ulw done", "[lane -> coordinator + ledger-lane] mass ulw finished", "[a:1 via b via c -> d] ulw",
    "run 'ulw' test file", "the ‘mass ulw’ line", "ulw 말고 그냥 답해", "ulw 없이 해줘", "ulw loop 말고", "ulw나 ulw-loop 없이", "ulw 하지 마", "ulw를 쓰지 않고",
  ])
    expect([no, readRequest(no)]).toEqual([no, nothing]);
  for (const [yes, workflows] of [
    ["No ulw-loop, just ulw this", []],
    ["avoid regressions, ulw the fix", []],
    ["No, ulw this", []],
    ["it's fine, don't wait, ulw it", []],
    ["[step 1 -> step 2] ulw this", []],
    ["ulw로 ulw-loop 없이 해줘", []],
    ["테스트 없이 ulw로 해줘", []],
    ["ulw로 고쳐줘. 설명은 하지 마", []],
    ["ulw-loop, not ulw-plan", ["ulw-loop"]],
  ] as const)
    expect([yes, readRequest(yes)]).toEqual([yes, { ultrawork: true, holdsRules: false, workflows: [...workflows] }]);
  expect(readRequest("ulw 대신 mass-ulw로 해줘")).toEqual({ ...nothing, workflows: ["mass-ulw"] });
  expect(readRequest('<skill name="mass-ulw" location="x">mass ulw</skill> now run it').workflows).toEqual([]);
});

test("a long pasted text is read at once", () => {
  for (const unit of ["A", "a.", "ulw", "ulw나 "]) {
    const long = unit.repeat(Math.ceil(100_000 / unit.length));
    const before = performance.now();
    readRequest(long);
    expect([unit, performance.now() - before < 1000]).toEqual([unit, true]);
  }
});

test("rules that came inside the message count: the next request gets the reminder", async () => {
  const later = async (first: string) => {
    fake?.dispose();
    world();
    await say(first);
    const atOnce = fake.sent.map((item) => item.text);
    await say("ulw more");
    return { atOnce, reminded: !fake.sent.at(-1)!.text.includes("RULES OF") };
  };
  for (const first of ["/skill:ultrawork fix it", "/skill:ultrawork", "/skill:ulw fix it", "ulw as before: <ultrawork-mode>\nold\n</ultrawork-mode>"])
    expect([first, await later(first)]).toEqual([first, { atOnce: [], reminded: true }]);
  // A pasted record alone asks for nothing, half a tag holds no rules, and these commands are not the ultrawork one.
  for (const first of ["<ultrawork-mode>\nold\n</ultrawork-mode>", "/skill:mass-ulw go", "/skill:ultrawork-notes go"])
    expect([first, await later(first)]).toEqual([first, { atOnce: [], reminded: false }]);
  // The engine leaves a command alone when a line break follows its name, so the rules have to be sent.
  expect((await later("/skill:ultrawork\nfix it")).atOnce.join()).toContain("RULES OF ultrawork");
  expect((await later("ulw, what is <ultrawork-mode>?")).atOnce.join()).toContain("RULES OF ultrawork");
  // Switched off by the user, the command unfolds nothing and must not count as rules.
  fake.dispose();
  fake = createFake(waiting, skills, ulw);
  await say("/skill:ultrawork go");
  expect(fake.entries).toHaveLength(0);
});

test("the rules enter once, then a reminder; a compaction brings them back", async () => {
  world();
  await say("ulw fix it");
  expect(fake.sent.at(-1)!.text).toContain("RULES OF ultrawork");
  await say("ulw more");
  expect(fake.sent.at(-1)!.text).not.toContain("RULES OF");
  await fake.fire("session_compact", {});
  await say("ulw again");
  expect(fake.sent.at(-1)!.text).toContain("RULES OF ultrawork");
  const count = fake.sent.length;
  await say("ulw", { source: "extension" });
  await say("hello");
  expect(fake.sent).toHaveLength(count);
  const result = (await say("and ulw-loop this", { streamingBehavior: "steer" })).find((value) => value !== undefined);
  expect(result?.text).toStartWith("and ulw-loop this");
  expect(result?.text).toContain("skills/ulw-loop/SKILL.md");
  fake.setSettings("ulw", { keywords: false });
  await say("ulw");
  expect(fake.sent).toHaveLength(count);
});

test("the first todo list of an armed session gets the delegation reminder once", async () => {
  world();
  const init = () => fake.fire("tool_result", { toolName: "todo", toolCallId: "x", input: { op: "init" }, content: [], isError: false });
  expect((await init()).every((value) => value === undefined)).toBe(true);
  await say("ulw go");
  expect(JSON.stringify(await init())).toContain("helpers pay off");
  expect((await init()).every((value) => value === undefined)).toBe(true);
});

test("a run goes from goals over proof and checkpoints to a gated end", async () => {
  world();
  const created = await good("create", twoGoals);
  expect(created.nextActions[0]).toContain("goal_set");
  fake.shared.service<GoalService>("goal").set(created.result.objective);
  const [first, second] = created.result.goals.map((item: LoopGoal) => item.id);
  expect((await loop("create", twoGoals)).error).toStartWith("ULW_PLAN_EXISTS:");
  expect((await loop("checkpoint", { goalId: first, status: "complete", evidence: "x" })).error).toStartWith("ULW_GOAL_NOT_ACTIVE");

  expect((await good("next")).result.goal.id).toBe(first);
  expect((await good("next")).result.resumed).toBe(true);
  expect((await loop("checkpoint", { goalId: first, status: "complete", evidence: "x" })).error).toContain(`${first}/C001`);
  expect((await loop("evidence", { goalId: first, criterionId: "C001", status: "pass", evidence: "ok", artifacts: ["none.log"] })).error).toStartWith("ULW_ARTIFACT_MISSING");
  put("health.log", "200");
  await good("evidence", { goalId: first, criterionId: "C001", status: "pass", evidence: "ok", artifacts: ["health.log"] });
  // C002 is not essential, so this goal may close; the end of the run may not leave it open.
  await good("checkpoint", { goalId: first, status: "complete", evidence: "done" });

  const { attemptDir } = (await good("next")).result;
  await good("evidence", { goalId: second, criterionId: "C001", status: "pass", evidence: "ok" });
  expect((await loop("checkpoint", { goalId: second, status: "complete", evidence: "x" })).error).toContain(`${first}/C002`);
  await good("evidence", { goalId: first, criterionId: "C002", status: "pass", evidence: "ok" });
  expect((await loop("checkpoint", { goalId: second, status: "complete", evidence: "x" })).error).toStartWith("ULW_GATE_REQUIRED");
  const { gate } = (await good("gate_template")).result;
  const untouched = (await loop("checkpoint", { goalId: second, status: "complete", evidence: "x", gate })).error!;
  expect(untouched).toContain("placeholder");
  expect(untouched).toContain("gateReview.reportPath does not exist");
  put(`${attemptDir}/transcript.txt`, "$ run\nok");
  put(`${attemptDir}/review.md`, "approved");
  const filled = JSON.parse(JSON.stringify(gate).replace(/<replace:[^>]*>/g, "checked"));
  const wrong = structuredClone(filled);
  wrong.manualQa.surfaceEvidence[0].surface = "browser";
  wrong.gateReview.by = "me";
  const refused = (await loop("checkpoint", { goalId: second, status: "complete", evidence: "x", gate: wrong })).error!;
  expect(refused).toContain("accepts screenshot, image");
  expect(refused).toContain("gateReview.by");
  put("gate.json", JSON.stringify({ qualityGate: filled }));
  const end = await good("checkpoint", { goalId: second, status: "complete", evidence: "all", gate: "gate.json" });
  expect(end.result.complete).toBe(true);
  expect((await loop("create", twoGoals)).error).toStartWith("ULW_PLAN_EXISTS_COMPLETE");
  const ledger = readFileSync(join(fake.home, ".numaru/ulw-loop/session-1/ledger.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(ledger.map((line) => line.kind)).toEqual([
    "plan_created", "goal_started", "evidence_captured", "goal_completed", "goal_started", "evidence_captured", "evidence_captured", "goal_completed", "aggregate_completed",
  ]);
});

test("a change of plan is applied whole or refused with reasons", async () => {
  world();
  const [first, second] = (await good("create", twoGoals)).result.goals.map((item: LoopGoal) => item.id);
  const why = { evidence: "saw it", rationale: "needed" };
  const steer = async (args: Record<string, unknown>) => (await good("steer", { ...why, ...args })).result;
  expect((await steer({ kind: "add_subgoal", title: "x", objective: "skip the tests" })).rejectedReasons[0]).toContain("weaken");
  expect((await steer({ kind: "reorder_pending", order: [second, "G9"] })).accepted).toBe(false);
  expect((await steer({ kind: "reorder_pending", order: [second, first] })).goals[0].id).toBe(second);
  await good("next");
  expect((await steer({ kind: "split_subgoal", goalId: second, children: [{ title: "a", objective: "b" }] })).rejectedReasons[0]).toContain("pending");
  const split = await steer({ kind: "split_subgoal", goalId: first, children: [{ title: "A", objective: "a" }, { title: "B", objective: "b" }] });
  expect(split.goals.map((item: { status: string }) => item.status)).toEqual(["in_progress", "superseded", "pending", "pending"]);
  await good("evidence", { goalId: second, criterionId: "C001", status: "pass", evidence: "ok" });
  await steer({ kind: "revise_criterion", goalId: second, criterionId: "C001", scenario: "another" });
  expect((await good("criteria", { goalId: second })).result.criteria[0]).toMatchObject({ scenario: "another", status: "pending" });
  // The same refusal from outside three times is a question for the user.
  const ids: string[] = [];
  for (const title of ["p", "q", "r"]) ids.push((await good("add_goal", { title, objective: title })).result.goal.id);
  const states = [];
  for (const goalId of ids) states.push((await good("checkpoint", { goalId, status: "blocked", evidence: "API token missing" })).result.goal.status);
  expect(states).toEqual(["blocked", "blocked", "needs_user_decision"]);
});

test("a blocked review puts its fixes before the last goal; batches wait for their members", async () => {
  world();
  await good("create", { ...twoGoals, goals: [twoGoals.goals[1]!] });
  const only = (await good("next")).result.goal.id;
  await good("evidence", { goalId: only, criterionId: "C001", status: "pass", evidence: "ok" });
  const fix = (await good("review_blockers", { goalId: only, title: "Fix", objective: "Fix it", evidence: "found a hole" })).result.goal.id;
  expect((await good("next")).result.goal.id).toBe(fix);
  const again = await good("create", { ...twoGoals, force: true });
  const [a, b] = again.result.goals.map((item: LoopGoal) => item.id);
  expect((await loop("create", { ...twoGoals, force: true, validationBatches: [{ batchId: "x", memberIds: [a, "G9"], finalGoalId: a }] })).error).toContain("Unknown goal");
  await good("create", { ...twoGoals, force: true, validationBatches: [{ batchId: "x", memberIds: [a, b], finalGoalId: a }] });
  await good("next");
  for (const criterionId of ["C001", "C002"]) await good("evidence", { goalId: a, criterionId, status: "pass", evidence: "ok" });
  expect((await loop("checkpoint", { goalId: a, status: "complete", evidence: "x" })).error).toStartWith("ULW_BATCH_OPEN");
});

test("lines of a change that was never finished vanish; parallel proof is not lost; links are refused", async () => {
  world();
  const [first] = (await good("create", twoGoals)).result.goals.map((item: LoopGoal) => item.id);
  const ledger = join(fake.home, ".numaru/ulw-loop/session-1/ledger.jsonl");
  writeFileSync(ledger, `${readFileSync(ledger, "utf8")}{"revision":2,"kind":"ghost"}\n{"broken`);
  await Promise.all(["C001", "C002"].map((criterionId) => good("evidence", { goalId: first, criterionId, status: "pass", evidence: "ok" })));
  expect(readFileSync(ledger, "utf8")).not.toMatch(/ghost|broken/);
  expect((await good("status")).result.summary.criteria).toEqual({ total: 3, open: 1 });
  expect(existsSync(join(fake.home, ".numaru/ulw-loop/session-1/.lock"))).toBe(false);
  fake.dispose();
  world();
  mkdirSync(join(fake.home, "elsewhere"));
  mkdirSync(join(fake.home, ".numaru"), { recursive: true });
  symlinkSync(join(fake.home, "elsewhere"), join(fake.home, ".numaru/ulw-loop"));
  expect((await loop("create", twoGoals)).error).toStartWith("ULW_PATH_INVALID");
});

test("an unfinished run goes on by itself, alone, up to eight times and only when something changed", async () => {
  world();
  fake.shared.service<TodoService>("todo").init([{ phase: "x", items: ["open"] }]);
  const [first] = (await good("create", twoGoals)).result.goals.map((item: LoopGoal) => item.id);
  await settle();
  expect(fake.sent).toHaveLength(1);
  expect(fake.sent[0]!.type).toBe("ulw-continue");
  // Nothing moved: this feature stays silent and the todo reminder takes over.
  await settle();
  expect(fake.sent.at(-1)!.type).toBe("numaru:todo-continue");
  await say("go");
  fake.sent.length = 0;
  for (let i = 0; i < 12; i++) {
    await good("evidence", { goalId: first, criterionId: "C001", status: "fail", evidence: `try ${i}` });
    await settle();
  }
  expect(fake.sent.filter((item) => item.type === "ulw-continue")).toHaveLength(8);
  await say("go");
  fake.sent.length = 0;
  await settle(answer, true);
  await settle([{ role: "assistant", stopReason: "error", content: [] }]);
  let busy = 1;
  fake.shared.service<WaitingService>("waiting").register("test", () => busy);
  await settle();
  expect(fake.sent.filter((item) => item.type === "ulw-continue")).toHaveLength(0);
  busy = 0;
  await settle();
  expect(fake.sent.at(-1)!.type).toBe("ulw-continue");
});

test("a plan is followed by its checkboxes until none is open", async () => {
  world();
  const work = async (op: string, args: object = {}) => fake.call("ulw_work", { op, ...args });
  put(".numaru/plans/ship.md", "# Ship\n\n## TODOs\n- [ ] 1. Build\n  - [ ] nested\n- [ ] 2. Test\n");
  put(".numaru/plans/other.md", "no boxes");
  expect(text(await work("start", { plan: "other" }))).toStartWith("ULW_PLAN_INVALID");
  expect(text(await work("start", { plan: "nope" }))).toContain(".numaru/plans/ship.md");
  await work("start", { plan: "ship" });
  await good("create", twoGoals);
  await settle();
  expect(fake.sent.at(-1)!.text).toContain("Next: 1. Build");
  expect(text(await work("complete"))).toStartWith("ULW_WORK_OPEN");
  put(".numaru/plans/ship.md", "# Ship\n\n## TODOs\n- [x] 1. Build\n- [~] 2. Test\n");
  await work("note", { text: "built" });
  await settle();
  expect(fake.sent.at(-1)!.text).toContain("Run the final checks");
  expect(fake.sent.at(-1)!.text).toContain("delivered in part");
  // A blocked row lets the plan close, but the answer, the record and the ledger call it unmet.
  const closed = JSON.parse(text(await work("complete")));
  expect(closed).toMatchObject({ status: "completed", unmet: ["2. Test"] });
  expect(closed.partial).toContain("goal_update");
  expect(readFileSync(join(fake.home, ".numaru/ulw-execute/ledger.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).at(-1)).toMatchObject({ kind: "work_completed", unmet: ["2. Test"] });
  await settle();
  // With the plan closed the loop run is next.
  expect(fake.sent.at(-1)!.text).toContain("numaru-ulw-loop");
  const file = join(fake.home, ".numaru/ulw-execute/works.json");
  await work("start", { plan: "ship" });
  const state = JSON.parse(readFileSync(file, "utf8"));
  state.works.at(-1).updatedAt = "2026-01-01T00:00:00.000Z";
  state.works.at(-1).sessions = ["dead"];
  writeFileSync(file, JSON.stringify(state));
  put(".numaru/plans/second.md", "- [ ] a\n");
  await work("start", { plan: "second" });
  put(".numaru/plans/second.md", "- [x] a\n");
  await settle();
  expect(fake.sent.at(-1)!.text).not.toContain("delivered in part");
  expect(JSON.parse(readFileSync(file, "utf8")).works.at(-2)).toMatchObject({ status: "paused" });
});

test("checklists count labelled rows below the known headings, else plain boxes", () => {
  expect(readChecklist("## TODOs\n- [x] T1.2a. a\n- [ ] note\n## Final Verification Wave\n- [ ] F1. b\n## Notes\n- [ ] 9. c\n")).toEqual({
    total: 2, completed: 1, blocked: 0, remaining: 1, next: "F1. b", gaps: [],
  });
  expect(readChecklist("```\n- [ ] 1. x\n```\n* [X] a\n- [~] b\n- [] c\n")).toEqual({ total: 3, completed: 1, blocked: 1, remaining: 1, next: "c", gaps: ["b"] });
  expect(readChecklist("## TODOs\n- [ ] no label\n").total).toBe(1);
});

test("only a finished answer is carried on", () => {
  const call = { type: "toolCall" };
  expect(finished([{ role: "assistant", stopReason: "length", content: [] }])).toBe(true);
  expect(finished([{ role: "assistant", stopReason: "toolUse", content: [call] }])).toBe(false);
  expect(finished([...answer, { role: "toolResult", isError: true, content: [{ type: "text", text: "Operation aborted" }] }])).toBe(false);
  expect(finished(undefined)).toBe(false);
});
