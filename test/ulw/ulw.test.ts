import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { birthOf } from "../../src/core/process.ts";
import { waiting } from "../../src/core/waiting.ts";
import { goal } from "../../src/goal/index.ts";
import type { GoalService, TodoService, WaitingService } from "../../src/services.ts";
import { skills } from "../../src/skills/index.ts";
import { todo } from "../../src/todo/index.ts";
import { finished, rulesFor, ulw } from "../../src/ulw/index.ts";
import { readRequest } from "../../src/ulw/keywords.ts";
import type { LoopGoal } from "../../src/ulw/loop.ts";
import { readChecklist, staleAfter, staleVariable } from "../../src/ulw/work.ts";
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
  expect(asked("mass ulw-loop this")).toEqual(["mass-ulw", "ulw-loop"]);
  expect(asked("mulw research")).toEqual(["mass-ulw", "ulw-research"]);
  expect(readRequest("/skill:ulw-plan the ulw thing")).toEqual({ ultrawork: true, holdsRules: false, workflows: [{ name: "ulw-plan", settled: false, loaded: true }] });
});

/** The workflows that are only named, so the model has to judge whether they were meant. */
const asked = (words: string) => readRequest(words).workflows.filter((item) => !item.settled && !item.loaded).map((item) => item.name);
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
    expect([yes, readRequest(yes)]).toEqual([yes, { ultrawork: true, holdsRules: false, workflows: workflows.map((name) => ({ name, settled: false, loaded: false })) }]);
  expect([readRequest("ulw 대신 mass-ulw로 해줘").ultrawork, asked("ulw 대신 mass-ulw로 해줘")]).toEqual([false, ["mass-ulw"]]);
  expect(readRequest('<skill name="mass-ulw" location="x">mass ulw</skill> now run it').workflows).toEqual([{ name: "mass-ulw", settled: false, loaded: true }]);
});

const settled = (words: string) => readRequest(words).workflows.filter((item) => item.settled).map((item) => item.name);
test("a command, a verb right before the name or a Korean request after it settles the workflow", () => {
  const mass = ["mass-ulw"];
  const research = ["ulw-research"];
  const both = ["mass-ulw", "ulw-research"];
  for (const [words, names] of [
    ["/mulw fix the tests", mass], ["/skill:mass-ulw split the docs", mass], ["/ulw-research compare them", research], ["/mulw research the options", both],
    ["run mass ulw on index.ts. Then report", mass], ["Run mass-ulw", mass], ["start mass ulw: fix it", mass], ["execute mass ulw research for this", both],
    ["use ulw-research to compare them", research], ["run mass ulw https://x.dev/?a=b now", mass], ["[Image #1] run mass ulw on this", mass],
    ["mass ulw 돌려줘", mass], ["mass ulw로 실행해줘", mass], ["mass ulw로 해 줘.", mass], ["ulw research 실행해", research], ["mass ulw research 돌려줘\n결과는 표로", both],
  ] as const)
    expect([words, settled(words)]).toEqual([words, [...names]]);
  for (const [words, names] of [
    ["fix the tests, mass ulw", mass], ["mass ulw is broken here", mass], ["how do I use mass ulw", mass], ["run the mass-ulw test suite", mass],
    ["Do mass ulw tests pass?", mass], ["use ulw research results from yesterday", research], ["run mass ulw on dev?", mass], ["run mass ulw on it. 이거 맞아？", mass],
    ["please use mass-ulw to split it", mass], ["[step 1 -> step 2] run mass ulw on this", mass], ["mass ulw 돌려도 돼?", mass], ["mass ulw 돌렸어", mass],
    ["mass ulw 돌려줘서 고마워", mass], ["mass ulw 했는데 결과가 없어", mass], ["run mass ulw.ts again", []], ["the test is 'run mass ulw now'", []],
    ["[lead via a -> b] run mass ulw on it", []], ["please don't run mass ulw", []], ["/mass-ulw is this right?", []],
  ] as const)
    expect([words, settled(words), asked(words)]).toEqual([words, [], [...names]]);
});

test("a settled workflow is a mode, research brings the browser skills, and nothing that is there already is read again", async () => {
  world();
  for (const name of ["ulw-research", "browser", "ultimate-browsing"]) put(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: The ${name} skill\n---\nRULES OF ${name}`);
  const lines = async (words: string) => {
    fake.sent.length = 0;
    await say(words);
    return fake.sent.map((item) => item.text).filter((line) => !line.includes("RULES OF ultrawork") && !line.startsWith("<numaru-ultrawork-reminder>"));
  };
  const heads = (found: string[]) => found.map((line) => `${/^<([a-z-]+)>/.exec(line)![1]} ${/skills\/([a-z-]+)\/SKILL/.exec(line)?.[1] ?? "-"}`);
  const both = await lines("run mass ulw research on the parsers");
  expect(heads(both)).toEqual(["numaru-mass-ulw-mode mass-ulw", "numaru-ulw-research-mode ulw-research", "numaru-skill-pointer browser", "numaru-skill-pointer ultimate-browsing"]);
  expect(both[0]).toContain("skills/mass-ulw/references/planning.md");
  expect(both[1]).toContain("mass-ulw was asked for as well");
  expect(both.join()).not.toContain("only being talked about");
  const maybe = await lines("is ulw research any good");
  expect(heads(maybe)).toEqual(["numaru-skill-pointer ulw-research", "numaru-skill-pointer browser", "numaru-skill-pointer ultimate-browsing"]);
  expect(maybe.every((line) => line.includes("only being talked about"))).toBe(true);
  const unfolded = await lines("/skill:mass-ulw go");
  expect(heads(unfolded)).toEqual(["numaru-mass-ulw-mode -"]);
  expect(unfolded[0]).toContain("planning.md");
  expect(heads(await lines("/skill:ulw-research go <skill name=\"browser\" location=\"x\">y</skill>"))).toEqual(["numaru-ulw-research-mode -", "numaru-skill-pointer ultimate-browsing"]);
  // The engine leaves a command alone when a line break follows its name, so the procedure has to be read.
  expect(heads(await lines("/skill:mass-ulw\ngo"))).toEqual(["numaru-mass-ulw-mode mass-ulw"]);

  const command = async (name: string, request: string) => {
    await fake.run(name, request);
    return fake.sent.at(-1)!.text;
  };
  const sent = await command("mass-ulw", "the docs");
  expect(sent).toContain("RULES OF mass-ulw");
  expect(sent.indexOf("numaru-mass-ulw-mode")).toBeGreaterThan(sent.indexOf('"the docs"'));
  expect(await command("mass-ulw", "is this right?")).not.toContain("-mode>");
  expect(await command("ulw-research", "the parsers")).toContain("skills/browser/SKILL.md");
  expect(await command("ulw-loop", "after mass ulw")).toContain("The message names mass-ulw");
  fake.setSettings("ulw", { keywords: false });
  expect(await command("ulw-loop", "after mass ulw")).not.toContain("The message names");
  expect(await command("mass-ulw", "the docs")).toContain("numaru-mass-ulw-mode");
});

test("the mark of a run moves in a terminal without changing its width, and stands still elsewhere", async () => {
  for (const mode of ["tui", "rpc"] as const) {
    fake?.dispose();
    world();
    fake.mode = mode;
    await good("create", twoGoals);
    fake.shared.service<GoalService>("goal").set("Ship it");
    const seen = new Set<string>();
    const look = async () => {
      await fake.fire("tool_result", { toolName: "ulw_loop", toolCallId: "x", input: { op: "status" }, content: [], isError: false });
      for (let i = 0; i < 40; i++) {
        seen.add(fake.status.get("ulw-loop")!);
        await new Promise((done) => setTimeout(done, 10));
      }
    };
    await look();
    expect([mode, new Set([...seen].map((line) => line.length)).size]).toEqual([mode, 1]);
    expect([mode, seen.size > 2]).toEqual([mode, mode === "tui"]);
    const goals = (await good("status")).result.goals.map((item: LoopGoal) => item.id);
    for (const goalId of goals) {
      await good("next");
      await good("checkpoint", { goalId, status: "failed", evidence: "no" });
    }
    await settle();
    expect([mode, fake.status.has("ulw-loop")]).toEqual([mode, false]);
    await new Promise((done) => setTimeout(done, 200));
    expect([mode, fake.status.has("ulw-loop")]).toEqual([mode, false]);
  }
});

test("the mark of a run needs its goal open and goes the moment the goal is closed", async () => {
  world();
  fake.mode = "rpc";
  const after = (toolName: string) => fake.fire("tool_result", { toolName, toolCallId: "x", input: {}, content: [], isError: false });
  await good("create", twoGoals);
  await after("ulw_loop");
  expect(fake.status.has("ulw-loop")).toBe(false);
  fake.shared.service<GoalService>("goal").set("Ship it");
  await after("goal_set");
  expect(fake.status.get("ulw-loop")).toBe("⚡ ultraworking");
  fake.shared.service<GoalService>("goal").update("blocked", "waits for the user");
  await after("goal_update");
  expect(fake.status.has("ulw-loop")).toBe(false);
});

test("a long pasted text is read at once", () => {
  for (const unit of ["A", "a.", "ulw", "ulw나 ", " ", "run mass ulw ", "[Image #1] ", "mass ulw로 "]) {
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
  for (const first of ["<ultrawork-mode>\nold\n</ultrawork-mode>", "/skill:ultrawork-notes go"])
    expect([first, await later(first)]).toEqual([first, { atOnce: [], reminded: false }]);
  const graph = await later("/skill:mass-ulw go");
  expect([graph.atOnce.length, graph.atOnce[0]!.startsWith("<numaru-mass-ulw-mode>"), graph.reminded]).toEqual([1, true, false]);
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

test("GPT models and DeepSeek V4.1 Flash get the other text of the rules, chosen for each request", async () => {
  world();
  put("skills/ultrawork/references/gpt.md", "GPT RULES");
  const rules = async (provider: string, id: string) => {
    fake.model = { provider, id };
    await fake.fire("session_compact", {});
    fake.sent.length = 0;
    await say("ulw fix it");
    return fake.sent.map((item) => item.text).join("\n");
  };
  for (const [provider, id] of [["opencodex", "gpt-6.2-sol"], ["openai", "GPT-6.3-astra"], ["openrouter", "openai/gpt-5.6-luna"], ["deepseek", "deepseek-v4.1-flash"], ["x", "deepseek-flash:free"]] as const)
    expect([id, await rules(provider, id)]).toEqual([id, "<ultrawork-mode>\nGPT RULES\n</ultrawork-mode>"]);
  for (const [provider, id] of [["anthropic", "claude-opus-5-6"], ["deepseek", "deepseek-v4-flash"], ["deepseek", "deepseek-v4-pro"]] as const)
    expect([id, await rules(provider, id)]).toEqual([id, "<ultrawork-mode>\nRULES OF ultrawork\n</ultrawork-mode>"]);
  // Once the rules are in, a GPT model gets the same reminder as every other one.
  await say("ulw more");
  expect(fake.sent.at(-1)!.text).toStartWith("<numaru-ultrawork-reminder>");
  expect(rulesFor(undefined)).toBe("default");
});

test("without the second text the rules of the skill itself are sent", async () => {
  world();
  fake.model = { provider: "openai", id: "gpt-6.2-sol" };
  await say("ulw fix it");
  expect(fake.sent.at(-1)!.text).toContain("RULES OF ultrawork");
});

test("the first todo list of an armed session gets the delegation reminder once", async () => {
  world();
  const init = () => fake.fire("tool_result", { toolName: "todo", toolCallId: "x", input: { op: "init" }, content: [], isError: false });
  expect((await init()).every((value) => value === undefined)).toBe(true);
  await say("ulw go");
  expect(JSON.stringify(await init())).toContain("helpers pay off");
  expect((await init()).every((value) => value === undefined)).toBe(true);
});

test("the delegation reminder has a switch of its own", async () => {
  world();
  fake.setSettings("ulw", { todoReminder: false });
  await say("ulw go");
  const results = await fake.fire("tool_result", { toolName: "todo", toolCallId: "x", input: { op: "init" }, content: [], isError: false });
  expect(results.every((value) => value === undefined)).toBe(true);
  expect(fake.sent.at(-1)!.text).toContain("ultrawork");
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

test("proof that is older than the last change is named before the gate and written down when the run closes over it", async () => {
  world();
  execFileSync("git", ["init", "-q"], { cwd: fake.home });
  put("app.txt", "one");
  const [first, second] = (await good("create", twoGoals)).result.goals.map((item: LoopGoal) => item.id);
  const prove = (goalId: string, criterionId: string) => good("evidence", { goalId, criterionId, status: "pass", evidence: "ok" });
  await good("next");
  await prove(first, "C001");
  await prove(first, "C002");
  await good("checkpoint", { goalId: first, status: "complete", evidence: "done" });
  const { attemptDir } = (await good("next")).result;
  put(`${attemptDir}/transcript.txt`, "$ run\nok");
  put(`${attemptDir}/review.md`, "approved");
  put("app.txt", "two");
  await prove(second, "C001");
  const form = await good("gate_template");
  expect(form.nextActions[0]).toContain(`${first}/C001, ${first}/C002.`);
  await prove(first, "C001");
  expect((await good("gate_template")).nextActions[0]).toContain(`proven: ${first}/C002.`);
  const gate = JSON.parse(JSON.stringify(form.result.gate).replace(/<replace:[^>]*>/g, "checked"));
  const end = await good("checkpoint", { goalId: second, status: "complete", evidence: "all", gate });
  expect(end.warnings.join()).toContain(`proven: ${first}/C002.`);
  const lines = readFileSync(join(fake.home, ".numaru/ulw-loop/session-1/ledger.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  expect(lines.findLast((line) => line.kind === "goal_completed").outdated).toEqual([`${first}/C002`]);
  await prove(first, "C002");
  expect((await good("gate_template", { goalId: second })).nextActions).toHaveLength(1);
  // Work that was replaced needs no proof any more, and proof of an unknown state is not called old.
  await good("create", { ...twoGoals, force: true });
  await good("next");
  await prove(first, "C001");
  put("app.txt", "three");
  expect((await good("gate_template")).nextActions[0]).toContain(`proven: ${first}/C001.`);
  await good("steer", { kind: "mark_blocked_superseded", goalId: first, children: [{ title: "New", objective: "n" }], evidence: "e", rationale: "r" });
  await good("next");
  expect((await good("gate_template")).nextActions).toHaveLength(1);
  renameSync(join(fake.home, ".git"), join(fake.home, "away"));
  await prove(second, "C001");
  renameSync(join(fake.home, "away"), join(fake.home, ".git"));
  expect((await good("gate_template")).nextActions).toHaveLength(1);
  // A result that is no pass has no state to compare with.
  await prove(second, "C001");
  const tree = async () => (await good("criteria", { goalId: second })).result.criteria[0].tree;
  expect(await tree()).toMatch(/^[0-9a-f]{40}/);
  await good("evidence", { goalId: second, criterionId: "C001", status: "fail", evidence: "broken" });
  expect(await tree()).toBeUndefined();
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

const used = (toolName: string, input: Record<string, unknown> = {}, isError = false) => fake.fire("tool_result", { toolCallId: "c", toolName, input, content: [], isError });
const continued = () => fake.sent.filter(({ type }) => type === "ulw-continue").length;
const stops = () => fake.notes.filter(({ message }) => message.startsWith("Ultrawork stopped")).length;

test("a turn that did work goes on although the state of the run is the same, still only eight times", async () => {
  world();
  await good("create", twoGoals);
  await settle();
  for (let i = 0; i < 12; i++) {
    await used("edit");
    await settle();
  }
  expect(continued()).toBe(8);
  expect(stops()).toBe(0);
});

test("a look at the state and a failed call are no work: the run stops and says so once, until there is work again", async () => {
  world();
  fake.hasUI = true;
  await good("create", twoGoals);
  await settle();
  await used("ulw_loop", { op: "status" });
  await used("ulw_work", { op: "list" });
  await used("edit", {}, true);
  await settle();
  await settle();
  expect([continued(), stops()]).toEqual([1, 1]);
  await used("edit");
  await settle();
  await settle();
  expect([continued(), stops()]).toEqual([2, 2]);
  await say("go");
  await settle();
  await settle();
  expect([continued(), stops()]).toEqual([3, 3]);
});

test("the stop is not told without a screen, nor while the goal or the todo list carries the session on", async () => {
  world();
  await good("create", twoGoals);
  await settle();
  await settle();
  expect(stops()).toBe(0);
  fake.hasUI = true;
  fake.shared.service<TodoService>("todo").init([{ phase: "x", items: ["open"] }]);
  await settle();
  expect(stops()).toBe(0);
  fake.shared.service<TodoService>("todo").set("open", "done");
  fake.shared.service<GoalService>("goal").set("ship");
  await settle();
  expect(stops()).toBe(0);
  fake.shared.service<GoalService>("goal").update("blocked", "why");
  await settle();
  expect(stops()).toBe(1);
});

test("a plan that is followed goes on after work too", async () => {
  world();
  put(".numaru/plans/ship.md", "- [ ] a\n");
  await fake.call("ulw_work", { op: "start", plan: "ship" });
  await settle();
  await used("bash");
  await settle();
  expect(continued()).toBe(2);
  await settle();
  expect(continued()).toBe(2);
});

test("every turn that is not carried on says why, and a closed session hands nothing on", async () => {
  world();
  const reasons = () => fake.emitted.filter(({ name }) => name === "ulw_continue_skipped").map(({ data }) => (data as { reason: string }).reason);
  await settle();
  expect(reasons()).toEqual(["not-continuable"]);
  const [first] = (await good("create", twoGoals)).result.goals.map((item: LoopGoal) => item.id);
  await settle([{ role: "assistant", stopReason: "error", content: [] }]);
  await settle();
  await settle();
  expect(reasons().slice(1)).toEqual(["terminal-outcome", "stale-signature"]);
  let busy = 1;
  fake.shared.service<WaitingService>("waiting").register("test", () => busy);
  await settle();
  expect(reasons().at(-1)).toBe("background-work-pending");
  busy = 0;
  for (let i = 0; i < 8; i++) {
    await good("evidence", { goalId: first, criterionId: "C001", status: "fail", evidence: `try ${i}` });
    await settle();
  }
  expect(reasons().at(-1)).toBe("continuation-cap-reached");
  const sent = fake.sent.length;
  // A new session in the same process starts from nothing: no count, no key and no answer of the old one.
  await fake.fire("agent_end", { messages: answer });
  await fake.fire("session_shutdown", {});
  await fake.fire("agent_settled", { aborted: false });
  expect(reasons().at(-1)).toBe("terminal-outcome");
  await settle();
  expect(fake.sent.length).toBe(sent + 1);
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
  Object.assign(state.works.at(-1), { startedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", sessions: ["dead"], transcripts: [join(fake.home, "dead.jsonl")] });
  writeFileSync(file, JSON.stringify(state));
  put(".numaru/plans/second.md", "- [ ] a\n");
  await work("start", { plan: "second" });
  put(".numaru/plans/second.md", "- [x] a\n");
  await settle();
  expect(fake.sent.at(-1)!.text).not.toContain("delivered in part");
  expect(JSON.parse(readFileSync(file, "utf8")).works.at(-2)).toMatchObject({ status: "paused" });
});

test("a work is left behind only when neither its record nor the file of a session on it moved; reading writes nothing", async () => {
  world();
  put(".numaru/plans/ship.md", "- [ ] a\n");
  await fake.call("ulw_work", { op: "start", plan: "ship" });
  const file = join(fake.home, ".numaru/ulw-execute/works.json");
  const old = "2026-01-01T00:00:00.000Z";
  const age = (transcript: string) => {
    const state = JSON.parse(readFileSync(file, "utf8"));
    Object.assign(state.works[0], { startedAt: old, updatedAt: old, transcripts: [transcript] });
    writeFileSync(file, JSON.stringify(state));
    return readFileSync(file, "utf8");
  };
  const status = async () => (JSON.parse(text(await fake.call("ulw_work", { op: "list" }))) as { status: string; staleSince?: string }[])[0];
  put("alive.jsonl", "{}\n");
  age(join(fake.home, "alive.jsonl"));
  expect(await status()).toMatchObject({ status: "active" });
  const written = age(join(fake.home, "gone.jsonl"));
  expect(await status()).toMatchObject({ status: "paused", staleSince: expect.any(String) });
  expect(readFileSync(file, "utf8")).toBe(written);
});

test("the quiet time comes from a variable when it holds a positive number", () => {
  expect(staleAfter({})).toBe(6 * 60 * 60 * 1000);
  expect(staleAfter({ [staleVariable]: " 1500 " })).toBe(1500);
  for (const wrong of ["0", "-5", "soon", ""]) expect(staleAfter({ [staleVariable]: wrong })).toBe(6 * 60 * 60 * 1000);
});

test("a light plan is checked once at the end, also after it was taken up again, until that is switched off", async () => {
  world();
  put(".numaru/plans/ship.md", "## TODOs\n- [ ] 1. Build\n\n## Final Verification Wave\n- [ ] F1. Run it\n");
  const start = async (more: object = {}) => JSON.parse(text(await fake.call("ulw_work", { op: "start", plan: "ship", ...more })));
  const next = async () => {
    await say("go on");
    await settle();
    return fake.sent.at(-1)!.text;
  };
  expect((await start()).work.light).toBeUndefined();
  expect(await next()).toContain("Verify on the real surface before a checkbox");
  await start({ light: true });
  expect(await next()).toContain("check once for the whole plan");
  expect((await start()).work.light).toBe(true);
  expect(await next()).not.toContain("Verify on the real surface before a checkbox");
  expect((await start({ light: false })).work.light).toBeUndefined();
  expect(await next()).toContain("Verify on the real surface before a checkbox");
  const ledger = readFileSync(join(fake.home, ".numaru/ulw-execute/ledger.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).light);
  expect(ledger).toEqual([undefined, true, true, undefined]);
});

test("checklists count labelled rows below the known headings, else plain boxes", () => {
  expect(readChecklist("## TODOs\n- [x] T1.2a. a\n- [ ] note\n## Final Verification Wave\n- [ ] F1. b\n## Notes\n- [ ] 9. c\n")).toEqual({
    total: 2, completed: 1, blocked: 0, remaining: 1, next: "F1. b", gaps: [],
  });
  expect(readChecklist("```\n- [ ] 1. x\n```\n* [X] a\n- [~] b\n- [] c\n")).toEqual({ total: 3, completed: 1, blocked: 1, remaining: 1, next: "c", gaps: ["b"] });
  expect(readChecklist("## TODOs\n- [ ] no label\n").total).toBe(1);
});

test("a fence closes only on a line of its own marks, and a backtick line with a backtick after it opens none", () => {
  const plan = "## TODOs\n- [ ] 1. first\n```\n```js\n- [ ] 2. inside\n```\n- [ ] 3. real\n";
  expect(readChecklist(plan)).toMatchObject({ total: 2, next: "1. first" });
  expect(readChecklist(plan.replace("- [ ] 1. first", "- [x] 1. first")).next).toBe("3. real");
  expect(readChecklist("~~~~\n~~~ \n- [ ] in\n~~~~  \n- [ ] out\n")).toMatchObject({ total: 1, next: "out" });
  expect(readChecklist("``` a`b\n- [ ] counted\n").next).toBe("counted");
  // Numaru stays more lenient than the original with the marks of a row.
  expect(readChecklist("## TODOs\n* [ ] 1.first\n").next).toBe("1.first");
});

test("only a finished answer is carried on", () => {
  const call = { type: "toolCall" };
  expect(finished([{ role: "assistant", stopReason: "length", content: [] }])).toBe(true);
  expect(finished([{ role: "assistant", stopReason: "toolUse", content: [call] }])).toBe(false);
  expect(finished([...answer, { role: "toolResult", isError: true, content: [{ type: "text", text: "Operation aborted" }] }])).toBe(false);
  expect(finished(undefined)).toBe(false);
  expect(finished([{ role: "assistant", stopReason: "toolUse", content: [] }])).toBe(true);
  expect(finished([{ role: "assistant", stopReason: "toolUse", content: [], stopDetails: { type: "refusal" } }])).toBe(false);
});

test("a cancelled call does not wait for the lock of a loop that another process holds", async () => {
  world();
  await good("create", twoGoals);
  const [dir] = execFileSync("find", [join(fake.home, ".numaru", "ulw-loop"), "-mindepth", "1", "-maxdepth", "1", "-type", "d"], { encoding: "utf8" }).trim().split("\n");
  const sleeper = Bun.spawn(["sleep", "30"]);
  try {
    writeFileSync(join(dir!, ".lock"), `${sleeper.pid} 00000000-0000-4000-8000-000000000000 ${birthOf(sleeper.pid)} ${Date.now()}`);
    const began = Date.now();
    const result = await fake.call("ulw_loop", { op: "next" }, AbortSignal.abort());
    expect([text(result), Date.now() - began < 1000]).toEqual([expect.stringMatching(/^ULW_LOCK_TIMEOUT: The call was cancelled while it waited/), true]);
  } finally {
    sleeper.kill();
  }
});
