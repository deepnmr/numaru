import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { birthOf } from "../../src/core/process.ts";
import { compile, fingerprint } from "../../src/graph/compile.ts";
import { forkedFrom, graph } from "../../src/graph/index.ts";
import { createRuns, infraDelays } from "../../src/graph/runs.ts";
import { createGraphStore } from "../../src/graph/store.ts";
import type { Definition, NodeInput } from "../../src/graph/types.ts";
import { skills } from "../../src/skills/index.ts";
import type { WaitingService } from "../../src/services.ts";
import { continueNote } from "../../src/workers/index.ts";
import { text } from "../support/fake-api.ts";
import { settled, world } from "../workers/support.ts";

let current: ReturnType<typeof world> | undefined;
afterEach(() => current?.fake.dispose());
const node = (id: string, dependsOn: string[] = [], more: Partial<NodeInput> = {}): NodeInput => ({ id, prompt: `TASK: ${id}. STOP WHEN done`, category: "quick", dependsOn, ...more });
const graphOf = (...nodes: NodeInput[]): Definition => ({ key: "k", name: "Test run", nodes });
const limits = { maxNodes: 64, maxPromptBytes: 262144 };

interface View {
  run_id: string;
  status: string;
  counts: Record<string, number>;
  nodes: { id: string; state: string; attempt: number; output?: string; error?: { code: string }; task_id?: string }[];
}
function open() {
  const it = (current = world(skills, graph));
  const call = async (action: string, args: Record<string, unknown> = {}) => {
    const result = await it.fake.call("workflow", { action, ...args });
    return { text: text(result), failed: result.isError === true, view: result.details as View };
  };
  const start = async (...nodes: NodeInput[]) => {
    const result = await call("start", { definition: graphOf(...nodes) });
    if (result.failed) throw new Error(result.text);
    await settled();
    return result.view.run_id;
  };
  const states = async (run_id: string) => Object.fromEntries((await call("snapshot", { run_id })).view.nodes.map((item) => [item.id, item.state]));
  /** The last process that works on a node. */
  const worker = (id: string) => it.played.findLast((played) => played.said[0]?.includes(`TASK: ${id}.`) || played.options.sessionDir.includes(tasks.get(id) ?? "no such worker"))!;
  const tasks = new Map<string, string>();
  const note = async (run_id: string) => {
    for (const item of (await call("snapshot", { run_id })).view.nodes) if (item.task_id) tasks.set(item.id, item.task_id);
  };
  const wakes = () => it.fake.sent.filter((message) => message.type === "graph-run").map((message) => message.text);
  return { ...it, call, start, states, worker, note, wakes };
}

test("a graph is checked before anything starts, and every fault is named", () => {
  const wrong = (definition: Definition) => {
    try {
      compile(definition, limits);
    } catch (error) {
      return (error as Error).message;
    }
    return "fine";
  };
  expect(wrong(graphOf())).toContain("no nodes");
  expect(wrong(graphOf(node("a", ["b"]), node("b", ["c"]), node("c", ["a"])))).toContain("circle: a -> c -> b -> a");
  expect(wrong(graphOf(node("a", ["a"]), node("a"), node("../x"), node("b", ["zz"])))).toMatch(/itself.*|twice.*/);
  expect(wrong(graphOf(node("a", [], { subagent_type: "worker" })))).toContain("choose one");
  expect(wrong(graphOf({ id: "a", prompt: "x" }))).toContain("needs a category");
  expect(wrong(graphOf(node("a", [], { model: "x/y" })))).toContain("only with a subagent_type");
  expect(wrong(graphOf(node("a", [], { prompt: "x".repeat(262145) })))).toContain("maxPromptBytes");
  expect(wrong(graphOf(...Array.from({ length: 65 }, (_, i) => node(`n${i}`))))).toContain("maxNodes");
  const shape = compile(graphOf(node("a"), node("b", ["a"]), node("c", ["b"]), node("d", ["a"])), limits);
  expect(shape).toMatchObject({ waves: [["a"], ["b", "d"], ["c"]], criticalPath: ["a", "b", "c"] });
  expect(shape.bottlenecks[0]).toEqual({ node: "a", blocks: 3 });
  // The order in which things are written down, and the skills, make no new graph.
  expect(fingerprint(graphOf(node("b", ["a", "c"]), node("a"), node("c")))).toBe(fingerprint(graphOf(node("a", [], { load_skills: ["x"] }), node("c"), node("b", ["c", "a"]))));
});

test("a node starts when its own dependencies are done, not when a wave is", async () => {
  const { start, states, worker, wakes, call, fake, played } = open();
  const run = await start(node("slow"), node("fast"), node("next", ["fast"]), node("last", ["slow", "next"]));
  expect(await states(run)).toEqual({ slow: "running", fast: "running", next: "pending", last: "pending" });
  worker("fast").answer("fast result");
  await settled();
  expect(await states(run)).toEqual({ slow: "running", fast: "completed", next: "running", last: "pending" });
  expect(fake.shared.service<WaitingService>("waiting").pending().by.graph).toBe(1);
  worker("next").answer("n");
  worker("slow").answer("s");
  await settled();
  expect(wakes()).toEqual([]);
  worker("last").answer("x".repeat(5000));
  await settled();
  const { view, text: shown } = await call("snapshot", { run_id: run });
  expect(view).toMatchObject({ status: "completed", counts: { completed: 4 } });
  expect(view.nodes[3]!.output).toHaveLength(2000);
  const path = /whole text in (\S+last\.txt)/.exec(shown)![1]!;
  expect(readFileSync(path, "utf8")).toHaveLength(5000);
  expect(wakes()).toHaveLength(1);
  expect(wakes()[0]).toContain("claim, not a proof");
  // A completed run refuses messages, so its message must not ask for one.
  expect((await call("send", { run_id: run, node_id: "last", message: "again" })).text).toStartWith("node_not_continuable");
  expect(wakes()[0]).toContain('"amend"');
  expect(wakes()[0]).not.toContain('"send"');
  expect(fake.shared.service<WaitingService>("waiting").pending().total).toBe(0);
  const again = await call("start", { definition: graphOf(node("slow"), node("fast"), node("next", ["fast"]), node("last", ["slow", "next"])) });
  expect(again.view.run_id).toBe(run);
  expect(played).toHaveLength(4);
  expect((await call("start", { definition: graphOf(node("other")) })).text).toStartWith("definition_conflict");
});

test("a failure holds up only what depends on it; retry runs just that and keeps the rest", async () => {
  const { start, states, worker, wakes, call, played } = open();
  const run = await start(node("a"), node("b"), node("after-a", ["a"]), node("after-b", ["b"]));
  worker("a").fail("boom");
  await settled();
  // Nothing is given up while something runs: a message could still save it.
  expect(await states(run)).toMatchObject({ a: "failed", "after-a": "pending" });
  expect((await call("retry", { run_id: run })).text).toStartWith("run_still_active");
  worker("b").answer("b");
  await settled();
  worker("after-b").answer("ab");
  await settled();
  expect(await states(run)).toEqual({ a: "failed", b: "completed", "after-a": "skipped", "after-b": "completed" });
  expect(wakes()[0]).toContain("First failure at a, task_error: boom");
  expect(wakes()[0]).toContain('"send"');
  expect((await call("retry", { run_id: run, node_id: "after-a" })).text).toContain("because of a");
  expect((await call("retry", { run_id: run, node_id: "b" })).text).toContain("Amend the graph");
  expect((await call("retry", { run_id: run, prompt: "x" })).text).toStartWith("invalid_arguments");
  const count = played.length;
  await call("retry", { run_id: run, node_id: "a", prompt: "TASK: a. another way" });
  await settled();
  expect(played).toHaveLength(count + 1);
  expect(worker("a").said).toEqual(["TASK: a. another way"]);
  worker("a").answer("ok");
  await settled();
  worker("after-a").answer("ok");
  await settled();
  const { view } = await call("snapshot", { run_id: run });
  expect(view.status).toBe("completed");
  expect(view.nodes.map((item) => item.attempt)).toEqual([2, 1, 1, 1]);
});

test("send steers a node at work and brings back one that failed, with what waited for it", async () => {
  const { start, states, worker, wakes, call, note, played, last } = open();
  const run = await start(node("a"), node("b"), node("c", ["a"]));
  await note(run);
  expect((await call("send", { run_id: run, node_id: "a", message: "faster" })).text).toContain("at work");
  expect(worker("a").said).toEqual([expect.any(String), "faster"]);
  expect((await call("send", { run_id: run, node_id: "c", message: "x" })).text).toStartWith("node_has_no_task");
  // A failure while another node runs: the message saves the run before anything was skipped.
  worker("a").answer("");
  await settled();
  worker("c").fail("boom");
  await settled();
  expect(await states(run)).toMatchObject({ c: "failed", b: "running" });
  await call("send", { run_id: run, node_id: "c", message: "try again" });
  await settled();
  expect(last().said).toEqual(["try again"]);
  expect(await states(run)).toMatchObject({ c: "running" });
  last().answer("saved");
  worker("b").fail("late");
  await settled();
  expect(wakes()).toHaveLength(1);
  await call("send", { run_id: run, node_id: "b", message: "once more" });
  await settled();
  last().answer("fine");
  await settled();
  expect((await call("snapshot", { run_id: run })).view.status).toBe("completed");
  expect(played).toHaveLength(5);
  expect((await call("send", { run_id: run, node_id: "b", message: "x" })).text).toStartWith("node_not_continuable");
  expect((await call("snapshot", { run_id: run })).text).toContain("returned NOTHING");
});

test("amend runs what changed and what depends on it, and nothing else", async () => {
  const { start, worker, call, played } = open();
  const nodes = [node("a"), node("b"), node("c", ["a"])];
  const run = await start(...nodes);
  const changed = [node("a", [], { prompt: "TASK: a. new" }), node("b"), node("c", ["a"]), node("d", ["b"])];
  const amend = (list: NodeInput[], key = "k") => call("amend", { run_id: run, definition: { ...graphOf(...list), key } });
  expect((await amend(changed)).text).toStartWith("amend_running_node");
  expect((await amend([...nodes, node("d")])).text).toStartWith("run_still_active");
  worker("a").answer("a");
  worker("b").answer("b");
  await settled();
  worker("c").answer("c");
  await settled();
  expect((await amend(changed, "other")).text).toStartWith("invalid_amendment");
  expect((await amend([node("a", ["c"]), node("c", ["a"])])).text).toStartWith("invalid_amendment");
  const count = played.length;
  await amend(changed);
  await settled();
  expect(played.slice(count).map((item) => item.said[0]!.slice(0, 10))).toEqual(["TASK: a. n", "TASK: d. S"]);
  worker("a").answer("a2");
  worker("d").answer("d");
  await settled();
  worker("c").answer("c2");
  await settled();
  expect((await call("snapshot", { run_id: run })).view).toMatchObject({ status: "completed", nodes: [{ output: "a2" }, { output: "b", attempt: 1 }, { output: "c2", attempt: 2 }, { output: "d" }] });
  // The skills are not part of what makes a node, so this runs nothing.
  await amend(changed.map((item) => ({ ...item, load_skills: ["code-review"] })));
  await settled();
  expect(played).toHaveLength(count + 3);
});

test("cancel ends everything, wait returns at once unless told to block, and foreign runs stay closed", async () => {
  const { start, states, worker, call, fake } = open();
  const run = await start(node("a"), node("b", ["a"]));
  expect((await call("wait", { run_id: run })).text).toContain("Still at work");
  const blocked = call("wait", { run_id: run, detach: false });
  await call("cancel", { run_id: run, reason: "not needed" });
  expect((await blocked).view.status).toBe("cancelled");
  expect(worker("a").closed).toBe(true);
  expect(await states(run)).toEqual({ a: "cancelled", b: "cancelled" });
  await call("retry", { run_id: run });
  await settled();
  expect(await states(run)).toEqual({ a: "running", b: "pending" });
  expect((await call("snapshot", { run_id: "dag_00000000-0000-4000-8000-000000000000" })).text).toStartWith("run_not_found");
  const other = join(fake.home, ".numaru", "graph", "somebody", "dag_00000000-0000-4000-8000-000000000001");
  mkdirSync(other, { recursive: true });
  expect((await call("snapshot", { run_id: "dag_00000000-0000-4000-8000-000000000001" })).text).toStartWith("run_not_owned");
});

test("skills are fixed at the start, a missing one is told, a node that cannot start fails the run", async () => {
  const { start, call, worker, fake } = open();
  const run = await start(node("a", [], { load_skills: ["verify-work", "nope"] }));
  expect(worker("a").said[0]).toStartWith('<skill name="verify-work">');
  expect((await call("snapshot", { run_id: run })).text).toContain('no skill "nope"');
  fake.setSettings("graph", { maxRuns: 1 });
  expect((await call("start", { definition: { ...graphOf(node("x")), key: "second" } })).text).toStartWith("run_limit");
  worker("a").answer("ok");
  await settled();
  const bad = await call("start", { definition: { ...graphOf(node("x", [], { category: undefined!, subagent_type: "ghost" }), node("y", ["x"])), key: "third" } });
  expect(bad.view).toMatchObject({ status: "failed", nodes: [{ state: "failed", error: { code: "start_failed" } }, { state: "skipped" }] });
});

test("after a restart finished nodes are kept, cut-off ones go on, unborn ones start again", async () => {
  const it = open();
  const run = await it.start(node("done"), node("cut"), node("unborn"), node("end", ["done", "cut", "unborn"]));
  await it.note(run);
  it.worker("done").answer("kept");
  const unborn = (await it.call("snapshot", { run_id: run })).view.nodes[2]!.task_id!;
  await it.fake.fire("session_shutdown", {});
  expect(it.wakes()).toEqual([]);
  // This one was stopped before its process had written anything.
  rmSync(join(it.fake.home, ".numaru", "workers", unborn, "session"), { recursive: true });
  const before = it.played.length;
  await it.fake.fire("session_start", { reason: "resume" });
  await settled();
  expect(await it.states(run)).toEqual({ done: "completed", cut: "running", unborn: "running", end: "pending" });
  expect(it.played.slice(before).map((item) => item.said[0]!.slice(0, 20)).toSorted()).toEqual(["TASK: unborn. STOP W", continueNote.slice(0, 20)].toSorted());
  for (const item of it.played.slice(before)) item.answer("ok");
  await settled();
  it.last().answer("end");
  await settled();
  expect((await it.call("snapshot", { run_id: run })).view).toMatchObject({ status: "completed", nodes: [{ output: "kept", attempt: 1 }, {}, {}, { output: "end" }] });
  await it.fake.fire("session_shutdown", {});
});

test("a run survives a crash between its two files and a torn log, and waits for a live holder", async () => {
  const it = open();
  const run = await it.start(node("a"), node("b", ["a"]));
  const dir = join(it.fake.home, ".numaru", "graph", "session-1", run);
  await it.fake.fire("session_shutdown", {});
  const record = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  const store = createGraphStore(join(it.fake.home, ".numaru", "graph"));
  rmSync(join(dir, "run.json"));
  appendFileSync(join(dir, "events.jsonl"), '{"seq":99,"type":"run.comp');
  const rebuilt = store.load("session-1", run)!;
  expect(rebuilt).toMatchObject({ status: "paused", seq: record.seq, diagnostics: [{ kind: "journal_recovered" }] });
  expect(rebuilt.nodes).toEqual(record.nodes);
  // Process 1 always lives and is never this one.
  writeFileSync(join(dir, "run.json"), JSON.stringify({ ...record, holder: 1 }));
  const before = it.played.length;
  await it.fake.fire("session_start", { reason: "resume" });
  await settled();
  expect(it.played).toHaveLength(before);
  expect((await it.call("retry", { run_id: run })).text).toStartWith("run_busy");
  await it.fake.fire("session_shutdown", {});
});

test("whether a run is free is decided on its latest record, under its lock", async () => {
  const it = open();
  const run = await it.start(node("a"));
  const dir = join(it.fake.home, ".numaru", "graph", "session-1", run);
  await it.fake.fire("session_shutdown", {});
  const store = createGraphStore(join(it.fake.home, ".numaru", "graph"));
  const record = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  // Another process takes the run between the listing and the decision. Process 1 always lives.
  const racing = {
    ...store,
    list: (session: string) => {
      const listed = store.list(session);
      writeFileSync(join(dir, "run.json"), JSON.stringify({ ...record, holder: 1, holderMark: undefined, updatedAt: new Date().toISOString() }));
      return listed;
    },
  };
  const runs = createRuns({ store: racing, workers: () => it.service, limits: () => ({ ...limits, maxRuns: 16 }), skill: () => undefined, onEvent: () => {}, onActivity: () => {}, onRevived: () => {} });
  const found = runs.recover("session-1");
  expect([found.resumed.length, found.busy.map((item) => item.holder)]).toEqual([0, [1]]);
});

test("a forked session takes over the paused runs of its origin; old runs are cleared away", async () => {
  const it = open();
  const run = await it.start(node("a"));
  await it.fake.fire("session_shutdown", {});
  const root = join(it.fake.home, ".numaru", "graph");
  const parent = join(it.cwd, "parent.jsonl");
  const child = join(it.cwd, "child.jsonl");
  writeFileSync(parent, '{"type":"session","id":"session-1"}\n');
  writeFileSync(child, `${JSON.stringify({ type: "session", id: "session-2", parentSession: parent })}\n`);
  expect(forkedFrom(child)).toBe("session-1");
  expect(forkedFrom(parent)).toBeUndefined();
  const store = createGraphStore(root);
  const runs = createRuns({
    store,
    workers: () => it.service,
    limits: () => ({ ...limits, maxRuns: 16 }),
    skill: () => undefined,
    onEvent: () => {},
    onActivity: () => {},
    onRevived: () => {},
  });
  const context = it.fake.api.context;
  it.fake.api.context = () => {
    const value = context();
    return { ...value, session: { ...value.session, id: () => "session-2" } };
  };
  expect(runs.recover("session-2").resumed).toEqual([]);
  expect(runs.recover("session-2", "session-1").resumed).toMatchObject([{ id: run, session: "session-2", status: "running" }]);
  await settled();
  expect(it.last().said).toEqual([continueNote]);
  runs.pause("done");
  expect(existsSync(join(root, "session-1", run))).toBe(false);
  expect(store.load("session-2", run)!.nodes[0]!.state).toBe("running");
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  utimesSync(join(root, "session-2", run, "events.jsonl"), old, old);
  expect(store.sweep(7)).toBe(0);
  const older = new Date(Date.now() - 29 * 24 * 3600 * 1000);
  utimesSync(join(root, "session-2", run, "events.jsonl"), older, older);
  expect(store.sweep(7)).toBe(1);
  expect(readdirSync(join(root, "session-2"))).toEqual([]);
});

test("people see the run below the input line and with /dag, programs through events and questions", async () => {
  const { fake, start, worker } = open();
  fake.mode = "tui";
  const run = await start(node("a", [], { label: "First step" }), node("b", ["a"]));
  worker("a").options.on({ kind: "activity", tool: "bash", line: undefined });
  await new Promise((done) => setTimeout(done, 300));
  const shown = fake.widgets.get("graph")!;
  expect(shown[0]).toContain("Test run running wave 1/2 0/2 completed, 1 running");
  expect(shown[1]).toContain("▶ First step · category:quick · bash");
  await fake.run("dag");
  expect(fake.notes.at(-1)!.message).toContain(run);
  await fake.run("dag", run);
  expect(fake.notes.at(-1)!.message).toContain("critical path: a -> b");
  expect(fake.emitted.filter((item) => item.name === "graph_event").map((item) => (item.data as { type: string }).type)).toEqual([
    "run.created", "run.started", "node.changed", "wave.started", "node.attached", "node.changed",
  ]);
  expect(fake.emitted.some((item) => item.name === "graph_activity")).toBe(true);
  const history = (await fake.rpc.get("graph.history")!({ run_id: run, since: 2, limit: 1 }, fake.context())) as { events: unknown[]; has_more: boolean };
  expect(history).toMatchObject({ events: [{ seq: 3 }], has_more: true });
  await fake.fire("session_shutdown", {});
  expect(fake.widgets.has("graph")).toBe(false);
});

/** A run that failed at `b`, and `b` at work again after a message. */
async function revived(it: ReturnType<typeof open>) {
  const run = await it.start(node("a"), node("b", ["a"]), node("c", ["b"]));
  it.worker("a").answer("a");
  await settled();
  it.worker("b").fail("boom");
  await settled();
  expect((await it.call("send", { run_id: run, node_id: "b", message: "again" })).failed).toBe(false);
  await settled();
  expect(await it.states(run)).toEqual({ a: "completed", b: "running", c: "skipped" });
  return run;
}

test("a node that was spoken to in a failed run can be stopped, and the run stays failed", async () => {
  const it = open();
  const run = await revived(it);
  const pending = () => it.fake.shared.service<WaitingService>("waiting").pending().by.graph ?? 0;
  expect(pending()).toBe(1);
  const stopped = await it.call("cancel", { run_id: run, reason: "enough" });
  expect(stopped.view.status).toBe("failed");
  expect(it.last().closed).toBe(true);
  expect(await it.states(run)).toEqual({ a: "completed", b: "cancelled", c: "skipped" });
  expect(pending()).toBe(0);
  expect(it.wakes()).toHaveLength(1);
  await it.call("retry", { run_id: run });
  await settled();
  expect(await it.states(run)).toEqual({ a: "completed", b: "running", c: "pending" });
});

test("a node that was spoken to in a failed run goes on after a restart, and its result counts", async () => {
  const it = open();
  const run = await revived(it);
  await it.fake.fire("session_shutdown", {});
  expect(it.last().closed).toBe(true);
  const before = it.played.length;
  await it.fake.fire("session_start", { reason: "resume" });
  await settled();
  expect(it.played).toHaveLength(before + 1);
  expect(it.last().said).toEqual([continueNote]);
  expect(it.fake.shared.service<WaitingService>("waiting").pending().by.graph).toBe(1);
  it.last().answer("repaired");
  await settled();
  expect((await it.call("snapshot", { run_id: run })).view).toMatchObject({ status: "failed", nodes: [{}, { state: "completed", output: "repaired" }, { state: "skipped" }] });
  expect(it.wakes().at(-1)).toContain("Node b");
  await it.call("retry", { run_id: run });
  await settled();
  expect(await it.states(run)).toMatchObject({ b: "completed", c: "running" });
  await it.fake.fire("session_shutdown", {});
});

test("when the worker of such a node is gone after a restart, the node fails and that is told", async () => {
  const it = open();
  const run = await revived(it);
  await it.note(run);
  const id = (await it.call("snapshot", { run_id: run })).view.nodes[1]!.task_id!;
  await it.fake.fire("session_shutdown", {});
  rmSync(join(it.fake.home, ".numaru", "workers", id), { recursive: true });
  await it.fake.fire("session_start", { reason: "resume" });
  await settled();
  expect((await it.call("snapshot", { run_id: run })).view.nodes[1]).toMatchObject({ state: "failed", error: { code: "resume_task_missing" } });
  expect(it.wakes().at(-1)).toContain("Node b");
  await it.fake.fire("session_shutdown", {});
});

test("nothing runs afresh while a node still answers, and a worker of an earlier attempt is out of reach", async () => {
  const it = open();
  const run = await revived(it);
  const changed = { ...graphOf(node("a", [], { prompt: "TASK: a. new" }), node("b", ["a"]), node("c", ["b"])) };
  expect((await it.call("amend", { run_id: run, definition: changed })).text).toContain("run_still_active: At work again after a message: b");
  expect((await it.call("retry", { run_id: run, node_id: "c" })).text).toStartWith("run_still_active");
  it.last().fail("again nothing");
  await settled();
  const count = it.played.length;
  await it.call("amend", { run_id: run, definition: changed });
  await settled();
  expect(await it.states(run)).toEqual({ a: "running", b: "pending", c: "pending" });
  // Its old worker has a session that could be continued, but that belongs to the graph before the change.
  expect((await it.call("send", { run_id: run, node_id: "b", message: "x" })).text).toStartWith("node_has_no_task");
  expect(it.played).toHaveLength(count + 1);
});

test("a run whose holder is gone is taken up although its pid belongs to another process now", async () => {
  const it = open();
  const run = await it.start(node("a"));
  const file = join(it.fake.home, ".numaru", "graph", "session-1", run, "run.json");
  await it.fake.fire("session_shutdown", {});
  const record = JSON.parse(readFileSync(file, "utf8"));
  const other = process.ppid;
  const states = async (more: object) => {
    writeFileSync(file, JSON.stringify({ ...record, holder: other, ...more }));
    const before = it.played.length;
    await it.fake.fire("session_start", { reason: "resume" });
    await settled();
    await it.fake.fire("session_shutdown", {});
    return it.played.length - before;
  };
  expect(await states({ holderMark: `${other} ${birthOf(other)}` })).toBe(0);
  // An older version writes its pid and leaves the mark of somebody else: then the time of writing decides.
  expect(await states({ holderMark: "1 ps:1" })).toBe(0);
  expect(await states({ holderMark: `${other} ${birthOf(other)}0` })).toBe(1);
});

test("a node whose worker's process dies starts again by itself twice, after 1 s and 2 s, and then fails", async () => {
  expect(infraDelays).toEqual([1000, 2000]);
  const it = open();
  const store = createGraphStore(join(it.fake.home, ".numaru", "graph", "own"));
  const runs = createRuns({ store, workers: () => it.service, limits: () => ({ ...limits, maxRuns: 16 }), skill: () => undefined, onEvent: () => {}, onActivity: () => {}, onRevived: () => {}, retryDelays: [20, 40] });
  it.service.onChange(runs.onWorker);
  const { run } = runs.start("session-1", it.cwd, graphOf(node("a")));
  await settled();
  const node0 = () => runs.get("session-1", run.id).nodes[0]!;
  const workers = () => it.played.filter((played) => played.said[0]?.includes("TASK: a."));
  workers().at(-1)!.crash();
  expect([node0().state, node0().infraRetries]).toEqual(["scheduled", 1]);
  await new Promise((done) => setTimeout(done, 60));
  expect(workers()).toHaveLength(2);
  workers().at(-1)!.crash();
  await new Promise((done) => setTimeout(done, 15));
  expect(workers()).toHaveLength(2);
  await new Promise((done) => setTimeout(done, 60));
  expect(workers()).toHaveLength(3);
  workers().at(-1)!.crash();
  expect(node0()).toMatchObject({ state: "failed", error: { code: "task_error" } });
  expect(runs.get("session-1", run.id).diagnostics.map((item) => item.message.split(":")[0])).toEqual(["retried after infra failure (1/2)", "retried after infra failure (2/2)"]);
  const other = runs.start("session-1", it.cwd, { ...graphOf(node("b")), key: "other" }).run;
  await settled();
  it.played.at(-1)!.fail("bad request");
  const plain = runs.get("session-1", other.id).nodes[0]!;
  expect([plain.state, plain.infraRetries]).toEqual(["failed", undefined]);
});

test("a run the user stops waits for resume, takes guidance on the way, and its nodes go on with it", async () => {
  const it = open();
  const run = await it.start(node("a"), node("b", ["a"]), node("c", ["a"]));
  expect((await it.call("guide", { run_id: run, message: "x" })).text).toStartWith("run_not_user_paused");
  const stopped = await it.call("stop", { run_id: run });
  expect(stopped.view).toMatchObject({ status: "paused", stopped_by_user: true });
  expect(it.worker("a").closed).toBe(true);
  const guide = async (args: Record<string, unknown>) => (await it.call("guide", { run_id: run, ...args })).view as unknown as { guidance: { id: string } };
  const all = (await guide({ message: "Keep the tests green." })).guidance.id;
  const forB = (await guide({ message: "Be brief.", node_id: "b" })).guidance.id;
  await guide({ guide_id: forB, message: "Be very brief." });
  const gone = (await guide({ message: "Never mind.", node_id: "c" })).guidance.id;
  await guide({ guide_id: gone, remove: true });
  expect((await it.call("guide", { run_id: run, message: "x", node_id: "zz" })).text).toStartWith("node_not_found");
  expect((await it.call("cancel", { run_id: run, node_id: "c" })).view.nodes.find((item) => item.id === "c")?.state).toBe("cancelled");
  // A restart does not take it up by itself.
  const before = it.played.length;
  await it.fake.fire("session_shutdown", {});
  await it.fake.fire("session_start", { reason: "resume" });
  await settled();
  expect([it.played.length, (await it.call("snapshot", { run_id: run })).view.status]).toEqual([before, "paused"]);
  expect((await it.call("resume", { run_id: run })).view.status).toBe("running");
  await settled();
  expect(it.played.at(-1)!.said).toEqual([continueNote, expect.stringContaining("Keep the tests green.")]);
  expect((await it.call("guide", { run_id: run, guide_id: all, message: "y" })).text).toStartWith("run_not_user_paused");
  it.played.at(-1)!.answer("a done");
  await settled();
  const b = it.worker("b");
  expect(b.said[0]).toContain("- Keep the tests green.\n- Be very brief.");
  expect(b.said[0]).not.toContain("Never mind.");
  b.answer("b done");
  await settled();
  expect((await it.call("snapshot", { run_id: run })).view).toMatchObject({ status: "completed", counts: { completed: 2, cancelled: 1 } });
});

test("in a stopped run a retry only stages the node, and resume runs it", async () => {
  const it = open();
  const run = await it.start(node("bad"), node("slow"));
  it.worker("bad").fail("bad request");
  await settled();
  await it.call("stop", { run_id: run });
  expect((await it.call("stop", { run_id: run })).text).toStartWith("run_not_running");
  const count = it.played.length;
  expect((await it.call("retry", { run_id: run, node_id: "bad" })).view.nodes.find((item) => item.id === "bad")?.state).toBe("pending");
  expect(it.played.length).toBe(count);
  await it.call("resume", { run_id: run });
  await settled();
  expect(it.played.slice(count).map((item) => item.said[0]?.slice(0, 12))).toContain("TASK: bad. S");
});

test("a cancelled call does not wait for the lock of a run that another process holds", async () => {
  const { start, fake } = open();
  const run = await start(node("a"));
  const sleeper = Bun.spawn(["sleep", "30"]);
  try {
    const lock = join(fake.home, ".numaru", "graph", "session-1", run, ".lock");
    writeFileSync(lock, `${sleeper.pid} 00000000-0000-4000-8000-000000000000 ${birthOf(sleeper.pid)} ${Date.now()}`);
    const began = Date.now();
    const cancelled = text(await fake.call("workflow", { action: "cancel", run_id: run, reason: "x" }, AbortSignal.abort()));
    expect([cancelled, Date.now() - began < 500]).toEqual([`The call was cancelled while it waited for ${lock}. Nothing was changed.`, true]);
    expect(text(await fake.call("workflow", { action: "cancel", run_id: run, reason: "x" }))).toStartWith(`Process ${sleeper.pid} (sleep) has held`);
  } finally {
    sleeper.kill();
  }
});
