// The durable state of a ulw-loop run: goals with success criteria, recorded proof, checkpoints and changes of plan.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord, writePrivateFile } from "../core/private-files.ts";
import { checkGate, gateTemplate } from "./gate.ts";
import { projectMark } from "./mark.ts";
import { folderName, locked, projectDir, UlwError, writeState } from "./store.ts";

type GoalStatus = "pending" | "in_progress" | "complete" | "failed" | "blocked" | "review_blocked" | "needs_user_decision";
const models = ["happy", "edge", "regression", "adversarial"] as const;
type Model = (typeof models)[number];

export interface Criterion {
  id: string;
  scenario: string;
  expectedEvidence: string;
  userModel: Model;
  essential: boolean;
  status: "pending" | "pass" | "fail" | "blocked";
  evidence?: string;
  notes?: string;
  artifacts?: string[];
  capturedAt?: string;
  /** What the project held when this was proven. Only a pass has it. */
  tree?: string;
}
export interface LoopGoal {
  id: string;
  title: string;
  objective: string;
  status: GoalStatus;
  attempt: number;
  criteria: Criterion[];
  updatedAt: string;
  evidence?: string;
  reason?: string;
  blocker?: string;
  steering?: "superseded" | "blocked";
  supersededBy?: string[];
}
interface Batch {
  batchId: string;
  memberIds: string[];
  finalGoalId: string;
}
export interface LoopPlan {
  version: 1;
  revision: number;
  mode: "aggregate" | "per_story";
  objective: string;
  createdAt: string;
  activeGoalId?: string;
  completedAt?: string;
  acknowledged: string[];
  batches: Batch[];
  goals: LoopGoal[];
}
export interface Driver {
  objective: string;
  state: "active" | "complete" | "blocked";
}
export interface Answer {
  result: Record<string, unknown>;
  nextActions: string[];
  warnings: string[];
}

const now = () => new Date().toISOString();
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const fail = (code: string, message: string): never => {
  throw new UlwError(code, message);
};
const need = (value: unknown, field: string): string => words(value) || fail("ULW_ARGUMENT_MISSING", `${field} is required.`);

function criteriaOf(input: unknown): Criterion[] {
  if (!Array.isArray(input) || input.length === 0)
    return fail("ULW_ARGUMENT_INVALID", "successCriteria needs at least one entry, or leave it out for placeholders.");
  return input.map((value: unknown, i): Criterion => {
    const row = isRecord(value) ? value : {};
    const model = row.userModel ?? "happy";
    if (!models.includes(model as Model)) fail("ULW_ARGUMENT_INVALID", `userModel must be one of ${models.join(", ")}.`);
    return {
      id: `C${String(i + 1).padStart(3, "0")}`,
      scenario: need(row.scenario, `successCriteria[${i}].scenario`),
      expectedEvidence: need(row.expectedEvidence, `successCriteria[${i}].expectedEvidence`),
      userModel: model as Model,
      essential: row.essential !== false,
      status: "pending",
    };
  });
}

function placeholders(id: string, objective: string): Criterion[] {
  const subject = squash(objective).slice(0, 80);
  const replace = (criterion: string) =>
    `Placeholder. Replace it with ulw_loop {op:"steer", kind:"revise_criterion", goalId:"${id}", criterionId:"${criterion}", scenario, expectedEvidence, evidence, rationale}`;
  return criteriaOf([
    { userModel: "happy", scenario: `The main case works: ${subject}`, expectedEvidence: replace("C001") },
    { userModel: "edge", scenario: "A boundary, empty or malformed case behaves", expectedEvidence: replace("C002") },
    { userModel: "regression", scenario: "What is next to the change still works", expectedEvidence: replace("C003"), essential: false },
  ]);
}

function newGoal(plan: Pick<LoopPlan, "goals">, title: string, objective: string, criteria?: unknown): LoopGoal {
  const highest = plan.goals.reduce((max, goal) => Math.max(max, Number(/^G(\d+)/.exec(goal.id)?.[1] ?? 0)), 0);
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 36).replace(/-+$/, "");
  const id = `G${String(highest + 1).padStart(3, "0")}${slug ? `-${slug}` : ""}`;
  return {
    id,
    title,
    objective,
    status: "pending",
    attempt: 0,
    criteria: criteria === undefined ? placeholders(id, objective) : criteriaOf(criteria),
    updatedAt: now(),
  };
}

/** List items of a brief become goals; without a list, its paragraphs do. */
export function goalsOfBrief(brief: string): { title: string; objective: string }[] {
  const items = brief
    .split(/\r?\n/)
    .flatMap((line) => /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line)?.[1] ?? [])
    .map(squash)
    .filter((item) => item && item.length <= 1200);
  const paragraphs = brief.split(/\n\s*\n/).map(squash).filter((text) => text && !text.startsWith("#"));
  const found = [...new Set(items.length > 0 ? items : paragraphs)];
  return (found.length > 0 ? found : ["Complete the requested objective."]).map((objective) => ({
    objective,
    title: objective.length > 72 ? `${objective.slice(0, 69).trimEnd()}...` : objective,
  }));
}

const schedulable = (goal: LoopGoal) => goal.steering === undefined;
const find = (plan: LoopPlan, id: string | undefined): LoopGoal =>
  plan.goals.find((goal) => goal.id === id) ?? fail("ULW_GOAL_NOT_FOUND", `No goal ${id ?? "(goalId missing)"}. Known: ${plan.goals.map((goal) => goal.id).join(", ")}`);
const open = (goal: LoopGoal) => goal.criteria.filter((criterion) => criterion.status !== "pass");

/** Passed criteria whose proof was taken from another state of the project. Unknown states are not held against it. */
const outdated = (goals: readonly LoopGoal[], tree: string | undefined) =>
  goals
    .filter((goal) => goal.steering !== "superseded")
    .flatMap((goal) => goal.criteria.filter((item) => tree !== undefined && item.tree !== undefined && item.tree !== tree).map((item) => `${goal.id}/${item.id}`));

/** Closed for good: complete, or replaced by goals that are all complete. `closing` counts as complete. */
function resolved(plan: LoopPlan, goal: LoopGoal, closing?: string): boolean {
  if (goal.id === closing) return true;
  if (goal.steering !== "superseded") return goal.status === "complete";
  const next = goal.supersededBy ?? [];
  return next.length > 0 && next.every((id) => resolved(plan, find(plan, id), closing));
}
const done = (plan: LoopPlan) => plan.completedAt !== undefined || plan.goals.every((goal) => resolved(plan, goal));
const isLast = (plan: LoopPlan, goal: LoopGoal) =>
  !resolved(plan, goal) && plan.goals.every((other) => resolved(plan, other, goal.id));

/** True while the run has a goal that can still be worked on without the user. */
export function runnable(plan: LoopPlan): boolean {
  return (
    !done(plan) &&
    plan.goals.some(
      (goal) => schedulable(goal) && (goal.status === "pending" || goal.status === "in_progress"),
    )
  );
}

function batchesOf(input: unknown, goals: readonly LoopGoal[]): Batch[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return fail("ULW_BATCH_INVALID", "validationBatches must be a list.");
  const used = new Set<string>();
  return input.map((value: unknown): Batch => {
    const row = isRecord(value) ? value : {};
    const batchId = need(row.batchId, "batchId");
    const memberIds = Array.isArray(row.memberIds) ? row.memberIds.map(String) : [];
    const finalGoalId = need(row.finalGoalId, "finalGoalId");
    if (memberIds.length < 2) fail("ULW_BATCH_INVALID", `Batch ${batchId} needs at least two members.`);
    if (!memberIds.includes(finalGoalId)) fail("ULW_BATCH_INVALID", `Batch ${batchId}: finalGoalId must be a member.`);
    for (const id of [`batch:${batchId}`, ...memberIds]) {
      if (used.has(id)) fail("ULW_BATCH_INVALID", `${id} is used twice.`);
      if (!id.startsWith("batch:") && !goals.some((goal) => goal.id === id)) fail("ULW_BATCH_INVALID", `Unknown goal ${id}.`);
      used.add(id);
    }
    return { batchId, memberIds, finalGoalId };
  });
}

/** Text that says something outside this computer refuses access: only the user can settle that. */
function blockerOf(evidence: string): string | undefined {
  const text = evidence.toLowerCase();
  return /\b(auth\w*|credential\w*|token|permission\w*|scope\w*|access|unauthorized|forbidden|401|403)\b/.test(text) &&
    /\b(unset|missing|required|requires|without|omit\w*|not set|not available)\b/.test(text)
    ? "external-authorization"
    : undefined;
}

const steerKinds = [
  "add_subgoal",
  "split_subgoal",
  "reorder_pending",
  "revise_pending_wording",
  "revise_criterion",
  "annotate_ledger",
  "mark_blocked_superseded",
] as const;
export const loopOps = [
  "status",
  "create",
  "next",
  "criteria",
  "evidence",
  "checkpoint",
  "gate_template",
  "steer",
  "add_goal",
  "review_blockers",
] as const;

export function createLoop(cwd: string, sessionId: string | undefined, driver: () => Driver | undefined) {
  const id = folderName(sessionId);
  const base = `.numaru/ulw-loop/${id}`;
  const file = "goals.json";
  const path = id === undefined ? undefined : join(cwd, base, file);
  const evidenceRoot = `.numaru/evidence/ulw/${id}`;
  const attemptDir = (goal: LoopGoal) => `${evidenceRoot}/${goal.id}/a${goal.attempt}`;

  function load(): LoopPlan | undefined {
    if (path === undefined || !existsSync(path)) return undefined;
    const plan: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(plan) || plan.version !== 1 || !Array.isArray(plan.goals)) return fail("ULW_PLAN_INVALID", `Unreadable plan: ${path}`);
    return plan as unknown as LoopPlan;
  }
  function require(): LoopPlan {
    const plan = load();
    if (plan) return plan;
    const parent = join(cwd, ".numaru/ulw-loop");
    const others = existsSync(parent) ? readdirSync(parent) : [];
    return fail(
      "ULW_PLAN_MISSING",
      `This session has no ulw-loop plan. Create one with ulw_loop {op:"create", brief}.${others.length ? ` Plans of other sessions: ${others.join(", ")}. Resume that session to continue one.` : ""}`,
    );
  }

  function advice(plan: LoopPlan): { nextActions: string[]; warnings: string[]; unknown: string | undefined } {
    const goal = driver();
    if (!goal) return { nextActions: [`No goal is registered: call goal_set with exactly this objective: ${plan.objective}`], warnings: [], unknown: undefined };
    const current = squash(goal.objective);
    const differs = current !== squash(plan.objective) && !plan.acknowledged.includes(current);
    return {
      nextActions: goal.state === "complete" ? [`The registered goal was closed early: call goal_set again with: ${plan.objective}`] : [],
      warnings: differs ? [`The registered goal differs from the objective of this plan: ${plan.objective} If that goal is other work, stop here, checkpoint blocked and ask the user which one counts; do not replace it.`] : [],
      unknown: differs ? current : undefined,
    };
  }

  function steps(plan: LoopPlan): string[] {
    if (plan.completedAt) return ["The run is complete. Report the result; unrelated work belongs in a new session."];
    const active = plan.goals.find((goal) => goal.id === plan.activeGoalId);
    const list: string[] = [];
    if (active) {
      const left = open(active);
      if (left.length > 0)
        list.push(`${active.id}: ${left.map((criterion) => criterion.id).join(", ")} still need proof. Run each scenario, then ulw_loop {op:"evidence", goalId, criterionId, status, evidence, artifacts}.`);
      else if (isLast(plan, active))
        list.push(`${active.id} is the last goal and passes: ulw_loop {op:"gate_template"}, fill it, then checkpoint with gate.`);
      else list.push(`${active.id} passes: ulw_loop {op:"checkpoint", goalId, status:"complete", evidence}.`);
    } else if (runnable(plan)) list.push('ulw_loop {op:"next"} starts the next goal.');
    for (const goal of plan.goals)
      if (goal.status === "needs_user_decision") list.push(`${goal.id} waits for the user: ${goal.reason}`);
      else if (goal.status === "failed" && schedulable(goal)) list.push(`${goal.id} failed: ulw_loop {op:"next", retryFailed:true} tries it again.`);
    return list;
  }
  const summary = (plan: LoopPlan) => ({
    goals: Object.fromEntries(
      [...new Set(plan.goals.map((goal) => goal.steering ?? goal.status))].map((state) => [state, plan.goals.filter((goal) => (goal.steering ?? goal.status) === state).length]),
    ),
    criteria: { total: plan.goals.flatMap((goal) => goal.criteria).length, open: plan.goals.flatMap(open).length },
  });
  function handoff(plan: LoopPlan, goal: LoopGoal, resumed: boolean) {
    return {
      goal,
      resumed,
      objective: plan.mode === "aggregate" ? plan.objective : goal.objective,
      last: isLast(plan, goal),
      attemptDir: attemptDir(goal),
      rule:
        plan.mode === "aggregate"
          ? "One registered goal covers the whole run. Do not call goal_update before the last goal passes its gate."
          : "Register this goal alone and finish it before the next one.",
    };
  }

  function steer(plan: LoopPlan, args: Record<string, unknown>): { entry: object; changed: LoopPlan } {
    const kind = String(args.kind);
    const evidence = words(args.evidence);
    const rationale = words(args.rationale);
    const reasons: string[] = [];
    const target = plan.goals.find((goal) => goal.id === args.goalId);
    const children = list(args.children).map((row) => (isRecord(row) ? { title: words(row.title), objective: words(row.objective) } : { title: "", objective: "" }));
    const order = list(args.order).map(String);
    const said = JSON.stringify([args.title, args.objective, args.scenario, args.expectedEvidence, args.children, evidence, rationale]).toLowerCase();
    if (!steerKinds.some((known) => known === kind)) reasons.push(`kind must be one of ${steerKinds.join(", ")}`);
    if (!evidence) reasons.push("evidence is required");
    if (!rationale) reasons.push("rationale is required");
    if (/\b(skip|bypass|weaken|remove|omit|auto[-\s]?complete|mark complete|complete faster)\b/.test(said) && /\b(tests?|verification|review|quality gate|complet(?:e|ion))\b/.test(said))
      reasons.push("a change of plan must not weaken how completion is proven");
    if (done(plan)) reasons.push("the plan is already complete");
    if (["split_subgoal", "revise_pending_wording", "mark_blocked_superseded", "revise_criterion"].includes(kind) && !target) reasons.push(`${kind} needs a known goalId`);
    if (["split_subgoal", "revise_pending_wording"].includes(kind) && target && target.status !== "pending") reasons.push(`${kind} works on a pending goal only`);
    if (kind === "add_subgoal" && (!words(args.title) || !words(args.objective))) reasons.push("add_subgoal needs title and objective");
    if (kind === "split_subgoal" && children.length === 0) reasons.push("split_subgoal needs children");
    if (children.some((row) => !row.title || !row.objective)) reasons.push("children need title and objective");
    if (kind === "revise_pending_wording" && !words(args.title) && !words(args.objective)) reasons.push("nothing to revise");
    if (kind === "reorder_pending") {
      const pending = plan.goals.filter((goal) => goal.status === "pending" && schedulable(goal)).map((goal) => goal.id);
      if (order.length === 0 || new Set(order).size !== order.length || order.some((name) => !pending.includes(name))) reasons.push(`order must name pending goals once each: ${pending.join(", ")}`);
    }
    const criterion = target?.criteria.find((item) => item.id === args.criterionId);
    if (kind === "revise_criterion") {
      if (target && !criterion) reasons.push("revise_criterion needs a known criterionId");
      if (!words(args.scenario) && !words(args.expectedEvidence) && args.userModel === undefined) reasons.push("nothing to revise");
      if (args.userModel !== undefined && !models.includes(args.userModel as Model)) reasons.push(`userModel must be one of ${models.join(", ")}`);
    }
    const base = { at: now(), mutation: kind, goalId: target?.id, evidence, message: rationale };
    if (reasons.length > 0) return { entry: { ...base, kind: "steering_rejected", reasons }, changed: plan };

    const next = structuredClone(plan);
    const goal = next.goals.find((item) => item.id === target?.id);
    if (goal) goal.updatedAt = now();
    if (kind === "add_subgoal") next.goals.push(newGoal(next, words(args.title), words(args.objective), args.successCriteria));
    if (kind === "reorder_pending")
      next.goals = [...order.map((name) => find(next, name)), ...next.goals.filter((item) => !order.includes(item.id))];
    if (kind === "revise_pending_wording" && goal) {
      goal.title = words(args.title) || goal.title;
      goal.objective = words(args.objective) || goal.objective;
    }
    if (kind === "revise_criterion" && goal)
      goal.criteria = goal.criteria.map((item) =>
        item.id !== criterion!.id
          ? item
          : {
              // A new question has no answer yet.
              id: item.id,
              essential: item.essential,
              scenario: words(args.scenario) || item.scenario,
              expectedEvidence: words(args.expectedEvidence) || item.expectedEvidence,
              userModel: (args.userModel as Model | undefined) ?? item.userModel,
              status: "pending",
            },
      );
    if ((kind === "split_subgoal" || kind === "mark_blocked_superseded") && goal) {
      if (children.length === 0) {
        goal.steering = "blocked";
        goal.status = "blocked";
        goal.reason = rationale;
      } else {
        const added: LoopGoal[] = [];
        for (const row of children) added.push(newGoal({ goals: [...next.goals, ...added] }, row.title, row.objective));
        goal.steering = "superseded";
        goal.supersededBy = added.map((item) => item.id);
        next.goals.splice(next.goals.indexOf(goal) + 1, 0, ...added);
        next.batches = next.batches.map((batch) =>
          batch.memberIds.includes(goal.id)
            ? {
                ...batch,
                memberIds: batch.memberIds.flatMap((name) => (name === goal.id ? goal.supersededBy! : [name])),
                finalGoalId: batch.finalGoalId === goal.id ? goal.supersededBy!.at(-1)! : batch.finalGoalId,
              }
            : batch,
        );
      }
      if (next.activeGoalId === goal.id) delete next.activeGoalId;
    }
    return { entry: { ...base, kind: kind === "revise_criterion" ? "criteria_revised" : "steering_accepted" }, changed: next };
  }

  function checkpoint(plan: LoopPlan, args: Record<string, unknown>, tree: string | undefined): Answer & { entries: object[] } {
    const goal = find(plan, words(args.goalId));
    const evidence = need(args.evidence, "evidence");
    const at = now();
    const { nextActions, warnings, unknown } = advice(plan);
    if (unknown !== undefined) plan.acknowledged.push(unknown);
    goal.updatedAt = at;
    if (args.status === "failed" || args.status === "blocked") {
      const blocker = blockerOf(evidence);
      const times = blocker === undefined ? 0 : plan.goals.filter((other) => other.id !== goal.id && other.blocker === blocker).length + 1;
      goal.status = times >= 3 ? "needs_user_decision" : args.status;
      goal.reason = evidence;
      if (blocker) goal.blocker = blocker;
      if (plan.activeGoalId === goal.id) delete plan.activeGoalId;
      return { result: { goal }, nextActions: steps(plan), warnings, entries: [{ at, kind: `goal_${goal.status}`, goalId: goal.id, evidence }] };
    }
    if (args.status !== "complete") return fail("ULW_ARGUMENT_INVALID", "status must be complete, failed or blocked.");
    if (goal.status !== "in_progress") fail("ULW_GOAL_NOT_ACTIVE", `${goal.id} is ${goal.status}. Start it with op "next".`);

    const last = isLast(plan, goal);
    const batch = plan.batches.find((item) => item.finalGoalId === goal.id);
    // Only a goal that is neither last nor alone may leave a non-essential criterion open.
    const missing = last
      ? plan.goals.filter((item) => item.steering !== "superseded").flatMap((item) => open(item).map((row) => `${item.id}/${row.id}`))
      : open(goal).filter((row) => plan.mode === "per_story" || row.essential || goal.criteria.every((item) => !item.essential)).map((row) => `${goal.id}/${row.id}`);
    if (missing.length > 0) fail("ULW_CRITERIA_OPEN", `These criteria have no passing proof: ${missing.join(", ")}`);
    const members = batch ? batch.memberIds.map((name) => find(plan, name)) : [];
    const waiting = members.filter((item) => !resolved(plan, item, goal.id) || (item.steering !== "superseded" && open(item).length > 0));
    if (waiting.length > 0) fail("ULW_BATCH_OPEN", `Batch ${batch!.batchId} still waits for ${waiting.map((item) => item.id).join(", ")}`);
    const old = last || batch ? outdated(last ? plan.goals : members, tree) : [];
    if (old.length > 0) warnings.push(`The project has changed since this was proven: ${old.join(", ")}. Run these scenarios again now, record the result with op "evidence", and tell the user when one no longer passes.`);
    if (last || batch) {
      const given = typeof args.gate === "string" ? (JSON.parse(readFileSync(resolve(cwd, args.gate), "utf8")) as unknown) : args.gate;
      if (given === undefined) fail("ULW_GATE_REQUIRED", 'This checkpoint needs a gate. Get its form with ulw_loop {op:"gate_template"}.');
      const { totalCriteria, passCount } = checkGate(given, cwd, attemptDir(goal));
      const expected = (last ? plan.goals.filter((item) => item.steering !== "superseded") : members).flatMap((item) => item.criteria).length;
      if (totalCriteria !== expected || passCount !== expected) fail("ULW_GATE_INVALID", `criteriaCoverage must count ${expected} criteria.`);
    }
    goal.status = "complete";
    goal.evidence = evidence;
    delete goal.reason;
    delete goal.blocker;
    if (plan.activeGoalId === goal.id) delete plan.activeGoalId;
    const entries: object[] = [{ at, kind: "goal_completed", goalId: goal.id, evidence, ...(old.length > 0 ? { outdated: old } : {}) }];
    if (batch) entries.push({ at, kind: "batch_closed", goalId: goal.id, message: batch.batchId });
    if (last) {
      plan.completedAt = at;
      entries.push({ at, kind: "aggregate_completed", evidence });
      return { result: { goal, complete: true }, nextActions: ["Every goal is complete: close the todo list, then goal_update {state:\"complete\"}."], warnings, entries };
    }
    return { result: { goal }, nextActions: [...nextActions, ...steps(plan)], warnings, entries };
  }

  /** Reads, changes and writes the plan while no other process can. Without entries nothing is written. */
  async function edit(run: (plan: LoopPlan) => Answer & { entries: object[]; plan?: LoopPlan }): Promise<Answer> {
    if (id === undefined) return fail("ULW_SESSION_REQUIRED", "This session has no id, so its run cannot be told apart from others.");
    require();
    const dir = projectDir(cwd, "ulw-loop", id);
    return locked(dir, () => {
      const plan = require();
      const { entries, plan: changed, ...answer } = run(plan);
      if (entries.length > 0) writeState(dir, file, changed ?? plan, entries);
      return answer;
    });
  }

  return {
    load,
    async run(op: string, args: Record<string, unknown>): Promise<Answer> {
      if (op === "status") {
        const plan = require();
        const active = plan.goals.find((goal) => goal.id === plan.activeGoalId);
        const about = advice(plan);
        return {
          result: { summary: summary(plan), complete: done(plan), objective: plan.objective, goals: plan.goals, evidenceRoot, currentAttemptDir: active && attemptDir(active), ledger: `${base}/ledger.jsonl` },
          nextActions: [...(plan.completedAt ? [] : about.nextActions), ...steps(plan)],
          warnings: plan.completedAt ? [] : about.warnings,
        };
      }
      if (op === "create") {
        const brief = need(args.brief, "brief");
        if (id === undefined) return fail("ULW_SESSION_REQUIRED", "This session has no id, so its run cannot be told apart from others.");
        const dir = projectDir(cwd, "ulw-loop", id);
        return locked(dir, () => {
          const old = load();
          if (old && args.force !== true)
            fail(
              done(old) ? "ULW_PLAN_EXISTS_COMPLETE" : "ULW_PLAN_EXISTS",
              done(old) ? "The run of this session is already complete. Start unrelated work in a new session; force:true overwrites its proof." : "This session already has a plan. Continue it, or pass force:true to replace it.",
            );
          const goals: LoopGoal[] = [];
          const given = args.goals === undefined ? goalsOfBrief(brief) : list(args.goals);
          for (const row of given) {
            const item = isRecord(row) ? row : {};
            goals.push(newGoal({ goals }, need(item.title, "goals[].title"), need(item.objective, "goals[].objective"), item.successCriteria));
          }
          if (goals.length === 0) fail("ULW_ARGUMENT_INVALID", "goals must not be empty.");
          const plan: LoopPlan = {
            version: 1,
            revision: old?.revision ?? 0,
            mode: args.mode === "per_story" ? "per_story" : "aggregate",
            objective: `Complete the durable ulw-loop plan in ${base}/${file}, including goals added later, within the original brief. ${base}/ledger.jsonl is the record.`,
            createdAt: now(),
            acknowledged: [],
            batches: batchesOf(args.validationBatches, goals),
            goals,
          };
          writePrivateFile(join(dir, "brief.md"), `${brief}\n`);
          writeState(dir, file, plan, [{ at: now(), kind: "plan_created", message: `${goals.length} goal(s)`, replaced: old !== undefined }]);
          return { result: { objective: plan.objective, goals }, nextActions: [...advice(plan).nextActions, ...steps(plan)], warnings: [] };
        });
      }
      if (op === "next")
        return edit((plan) => {
          const at = now();
          const active = plan.goals.find((goal) => goal.status === "in_progress" && schedulable(goal));
          if (active) return { result: handoff(plan, active, true), nextActions: steps(plan), warnings: [], entries: [] };
          const goal =
            plan.goals.find((item) => item.status === "pending" && schedulable(item)) ??
            (args.retryFailed === true ? plan.goals.find((item) => item.status === "failed" && schedulable(item)) : undefined);
          if (!goal || plan.completedAt) return { result: { none: true, summary: summary(plan) }, nextActions: steps(plan), warnings: [], entries: [] };
          const retried = goal.status === "failed";
          goal.status = "in_progress";
          goal.attempt++;
          goal.updatedAt = at;
          delete goal.reason;
          delete goal.blocker;
          plan.activeGoalId = goal.id;
          projectDir(cwd, "evidence", "ulw", id!, goal.id, `a${goal.attempt}`);
          return {
            result: handoff(plan, goal, false),
            nextActions: [...advice(plan).nextActions, ...steps(plan)],
            warnings: [],
            entries: [{ at, kind: retried ? "goal_retried" : "goal_started", goalId: goal.id, message: `attempt ${goal.attempt}` }],
          };
        });
      if (op === "criteria") {
        const goal = find(require(), words(args.goalId));
        return { result: { goalId: goal.id, criteria: goal.criteria }, nextActions: [], warnings: [] };
      }
      if (op === "evidence") {
        const tree = args.status === "pass" ? await projectMark(cwd) : undefined;
        return edit((plan) => {
          const goal = find(plan, words(args.goalId));
          const criterion =
            goal.criteria.find((item) => item.id === args.criterionId) ??
            fail("ULW_CRITERION_NOT_FOUND", `${goal.id} has ${goal.criteria.map((item) => item.id).join(", ")}.`);
          if (!["pass", "fail", "blocked"].includes(String(args.status))) fail("ULW_ARGUMENT_INVALID", "status must be pass, fail or blocked.");
          const evidence = need(args.evidence, "evidence");
          const artifacts = list(args.artifacts).map((value) => {
            const full = resolve(cwd, need(value, "artifacts[]"));
            if (!existsSync(full)) fail("ULW_ARTIFACT_MISSING", `This artifact does not exist: ${full}`);
            const rel = relative(cwd, full);
            return rel.startsWith("..") || isAbsolute(rel) ? full : rel.split(sep).join("/");
          });
          const before = criterion.status;
          criterion.status = args.status as Criterion["status"];
          criterion.evidence = evidence;
          criterion.capturedAt = goal.updatedAt = now();
          if (words(args.notes)) criterion.notes = words(args.notes);
          if (artifacts.length > 0) criterion.artifacts = [...new Set(artifacts)];
          else delete criterion.artifacts;
          if (tree) criterion.tree = tree;
          else delete criterion.tree;
          return {
            result: { goalId: goal.id, criterion },
            nextActions: steps(plan),
            warnings: [],
            entries: [{ at: criterion.capturedAt, kind: { pass: "evidence_captured", fail: "criterion_failed", blocked: "criterion_blocked" }[criterion.status as "pass"], goalId: goal.id, criterionId: criterion.id, before, evidence, artifacts, tree }],
          };
        });
      }
      if (op === "checkpoint") {
        const tree = args.status === "complete" && args.gate !== undefined ? await projectMark(cwd) : undefined;
        return edit((plan) => checkpoint(plan, args, tree));
      }
      if (op === "gate_template") {
        const plan = require();
        const goal = find(plan, words(args.goalId) || plan.activeGoalId);
        const old = outdated(plan.goals, await projectMark(cwd));
        return {
          result: { attemptDir: attemptDir(goal), gate: gateTemplate(attemptDir(goal), plan.goals.filter((item) => item.steering !== "superseded").flatMap((item) => item.criteria).length) },
          nextActions: [
            ...(old.length > 0 ? [`The project has changed since this was proven: ${old.join(", ")}. Run these scenarios again and record them with op "evidence" first, then change nothing more.`] : []),
            "Replace every <replace:...>, put the files into attemptDir, then checkpoint with gate as an object or a path.",
          ],
          warnings: [],
        };
      }
      if (op === "steer")
        return edit((plan) => {
          const { entry, changed } = steer(plan, args);
          const reasons = (entry as { reasons?: string[] }).reasons;
          return { result: { accepted: !reasons, rejectedReasons: reasons ?? [], goals: changed.goals.map((goal) => ({ id: goal.id, title: goal.title, status: goal.steering ?? goal.status })) }, nextActions: steps(changed), warnings: [], entries: [entry], plan: changed };
        });
      if (op === "add_goal")
        return edit((plan) => {
          if (plan.completedAt) fail("ULW_PLAN_EXISTS_COMPLETE", "The run is already complete.");
          const goal = newGoal(plan, need(args.title, "title"), need(args.objective, "objective"), args.successCriteria);
          plan.goals.push(goal);
          return { result: { goal }, nextActions: steps(plan), warnings: [], entries: [{ at: now(), kind: "goal_added", goalId: goal.id, message: goal.title }] };
        });
      if (op === "review_blockers")
        return edit((plan) => {
          const goal = find(plan, words(args.goalId));
          if (goal.status !== "in_progress" || !isLast(plan, goal)) fail("ULW_NOT_LAST_GOAL", `${goal.id} is not the last goal in progress.`);
          const evidence = need(args.evidence, "evidence");
          const added = newGoal(plan, need(args.title, "title"), need(args.objective, "objective"), args.successCriteria);
          // The reviewed goal is taken up again after the blockers: it goes behind them, with its proof kept.
          goal.status = "pending";
          goal.reason = evidence;
          delete plan.activeGoalId;
          plan.goals = [...plan.goals.filter((item) => item !== goal), added, goal];
          return {
            result: { blocked: goal.id, goal: added },
            nextActions: steps(plan),
            warnings: [],
            entries: [
              { at: now(), kind: "goal_review_blocked", goalId: goal.id, evidence },
              { at: now(), kind: "goal_added", goalId: added.id, message: added.title },
            ],
          };
        });
      return fail("ULW_ARGUMENT_INVALID", `op must be one of ${loopOps.join(", ")}.`);
    },
  };
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
