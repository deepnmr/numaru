// Carries out graphs. A node starts as soon as everything it depends on is completed; the waves only group the news.
// A failed node holds up what depends on it and nothing else.
import { randomUUID } from "node:crypto";
import { heldElsewhere, ownMark } from "../core/process.ts";
import type { ModelRef } from "../contract.ts";
import type { WorkerChange, WorkerRecord, WorkerRequest, WorkersService } from "../services.ts";
import { compare, compile, dependencies, dependents, fingerprint, type Limits } from "./compile.ts";
import { reduce, renewed } from "./reduce.ts";
import { runName, type GraphStore } from "./store.ts";
import {
  GraphError,
  nodeDone,
  runDone,
  type Definition,
  type Diagnostic,
  type GraphNode,
  type NodeInput,
  type NodeState,
  type Run,
  type RunEvent,
  type RunEventInput,
} from "./types.ts";

export const previewChars = 2000;
/** A node whose worker never got to work is started again this often after a crash. */
const maxReadmissions = 3;
const isActive = (state: NodeState) => state === "scheduled" || state === "running";
/** Nodes at work: in a run that has ended, those that somebody spoke to again. */
export const atWork = (run: Run): string[] => run.nodes.filter((node) => isActive(node.state)).map((node) => node.id);
const isWaiting = (state: NodeState) => state === "pending" || state === "blocked";
const hasMissed = (state: NodeState) => nodeDone(state) && state !== "completed";

export interface RunsOptions {
  store: GraphStore;
  workers(): WorkersService;
  limits(): Limits & { maxRuns: number };
  skill(name: string, cwd: string): string | undefined;
  onEvent(event: RunEvent, run: Run): void;
  onActivity(run: Run, node: GraphNode, worker: WorkerRecord): void;
  /** A node of a run that had already failed came to an end, after somebody spoke to it. */
  onRevived(run: Run, node: GraphNode): void;
}

export function parseModel(text: string): ModelRef {
  const at = text.indexOf("/");
  if (at < 1 || at === text.length - 1) throw new GraphError("invalid_definition", `"${text}" is no model; write provider/name.`);
  return { provider: text.slice(0, at), id: text.slice(at + 1) };
}

export function createRuns(options: RunsOptions) {
  const { store } = options;
  /** Runs this process works on or has worked on, as they are now. */
  const held = new Map<string, Run>();
  const waves = new Map<string, { started: Set<number>; done: Set<number> }>();
  const stopping = new Set<string>();
  const waiters = new Map<string, Set<(run: Run) => void>>();
  const now = () => new Date().toISOString();

  function emit(run: Run, input: RunEventInput): Run {
    const event = { ...input, seq: run.seq + 1, at: now() } as RunEvent;
    const next = { ...reduce(run, event), holder: process.pid, holderMark: ownMark() };
    store.append(next, event);
    held.set(next.id, next);
    options.onEvent(event, next);
    return next;
  }
  const nodeOf = (run: Run, id: string): GraphNode => {
    const node = run.nodes.find((item) => item.id === id);
    if (!node) throw new GraphError("node_not_found", `Run ${run.id} has no node "${id}". Nodes: ${run.nodes.map((item) => item.id).join(", ")}.`, [id]);
    return node;
  };
  const inputOf = (run: Run, id: string): NodeInput => run.definition.nodes.find((item) => item.id === id)!;
  const change = (run: Run, id: string, to: NodeState, reason: string, more: object = {}) =>
    emit(run, { type: "node.changed", node: id, from: nodeOf(run, id).state, to, reason, ...more });
  const fail = (run: Run, id: string, code: string, message: string) => change(run, id, "failed", "failed", { error: { code, message, at: now() } });

  function get(session: string, id: string): Run {
    const run = held.get(id) ?? (runName.test(id) ? store.load(session, id) : undefined);
    if (run?.session === session) return run;
    if (run || store.elsewhere(id)) throw new GraphError("run_not_owned", `Run ${id} belongs to another session.`);
    throw new GraphError("run_not_found", `There is no run "${id}".`);
  }
  const list = (session: string): Run[] =>
    store
      .list(session)
      .map((run) => held.get(run.id) ?? run)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  function materialize(node: NodeInput, cwd: string, diagnostics: Diagnostic[]): string {
    const texts: string[] = [];
    for (const name of node.load_skills ?? []) {
      const body = options.skill(name, cwd);
      if (body === undefined) diagnostics.push({ kind: "missing_skill", node: node.id, message: `There is no skill "${name}"; the node runs without it.`, at: now() });
      else texts.push(`<skill name="${name}">\n${body}\n</skill>\n\n`);
    }
    return texts.join("") + node.prompt;
  }
  const fresh = (node: NodeInput, cwd: string, diagnostics: Diagnostic[]): GraphNode => ({
    id: node.id,
    state: "pending",
    effectivePrompt: materialize(node, cwd, diagnostics),
    attempt: 0,
    execAttempt: 0,
    createdAt: now(),
  });
  function checkCapacity(session: string, id?: string): void {
    const { maxRuns } = options.limits();
    const active = list(session).filter((run) => run.id !== id && !runDone(run.status)).length;
    if (active >= maxRuns)
      throw new GraphError("run_limit", `${active} runs of this session are not finished; ${maxRuns} is the most (setting graph.maxRuns). Wait for one, or cancel one.`);
  }
  function checkModels(definition: Definition): void {
    for (const node of definition.nodes) if (node.model !== undefined) parseModel(node.model);
  }

  function tellWaves(run: Run): Run {
    const told = waves.get(run.id);
    if (!told) return run;
    let next = run;
    for (const wave of told.started) {
      const nodes = run.waves[wave];
      if (told.done.has(wave) || !nodes?.every((id) => nodeDone(nodeOf(run, id).state))) continue;
      told.done.add(wave);
      next = emit(next, { type: "wave.completed", wave, nodes });
    }
    return next;
  }
  function settle(id: string): void {
    const run = held.get(id)!;
    waves.delete(id);
    const waiting = waiters.get(id);
    waiters.delete(id);
    for (const done of waiting ?? []) done(run);
  }
  function requestFor(run: Run, node: GraphNode): WorkerRequest {
    const input = inputOf(run, node.id);
    return {
      owner: `graph:${run.id}:${node.id}`,
      title: `${run.name}/${input.label ?? node.id}`,
      prompt: node.effectivePrompt,
      cwd: run.cwd,
      ...(input.category === undefined ? { agent: input.subagent_type! } : { category: input.category }),
      ...(input.model === undefined ? {} : { model: parseModel(input.model) }),
    };
  }

  /** Starts what can start, skips what never can, and ends the run when nothing is left. */
  function advance(id: string): void {
    let run = held.get(id)!;
    while (run.status === "running" && !stopping.has(id)) {
      const busy = run.nodes.some((node) => isActive(node.state));
      // Skipping waits until nothing runs: a message may still bring a failed node back and complete it.
      if (!busy) {
        const missed = run.nodes.filter((node) => hasMissed(node.state)).map((node) => node.id);
        for (const name of dependents(run.definition, missed)) if (isWaiting(nodeOf(run, name).state)) run = change(run, name, "skipped", "skipped");
      }
      run = tellWaves(run);
      const current = run;
      const ready = current.nodes.filter(
        (node) => isWaiting(node.state) && dependencies(inputOf(current, node.id)).every((other) => nodeOf(current, other).state === "completed"),
      );
      if (ready.length === 0) {
        if (busy) return;
        const failed = run.waves.flat().find((name) => nodeOf(current, name).state === "failed");
        if (failed) emit(run, { type: "run.failed", error: { ...nodeOf(run, failed).error!, node: failed } });
        else emit(run, { type: "run.completed" });
        settle(id);
        return;
      }
      for (const node of ready) run = change(run, node.id, "scheduled", "scheduled");
      const told = waves.get(id) ?? { started: new Set<number>(), done: new Set<number>() };
      waves.set(id, told);
      for (const [wave, members] of run.waves.entries()) {
        const nodes = members.filter((member) => ready.some((node) => node.id === member));
        if (nodes.length === 0) continue;
        told.started.add(wave);
        told.done.delete(wave);
        run = emit(run, { type: "wave.started", wave, nodes });
      }
      for (const node of ready)
        try {
          run = emit(run, { type: "node.attached", node: node.id, workerId: options.workers().start(requestFor(run, node)).id });
        } catch (error) {
          run = fail(run, node.id, "start_failed", error instanceof Error ? error.message : String(error));
        }
      // Go round again: when every start was refused, nothing would call back.
    }
  }

  /** Takes over what became of a worker. */
  function fold(worker: WorkerRecord): void {
    const [owner, id = "", name = ""] = worker.owner.split(":");
    let run = owner === "graph" ? held.get(id) : undefined;
    const node = run?.nodes.find((item) => item.id === name);
    if (!run || !node || node.workerId !== worker.id || stopping.has(id) || worker.state === "queued") return;
    if (worker.state === "running") {
      if (node.state !== "running") change(run, name, "running", nodeDone(node.state) ? "revived" : "started");
      return;
    }
    if (nodeDone(node.state)) return;
    if (worker.state === "completed") {
      store.writeResult(run, name, worker.text);
      run = change(run, name, "completed", "succeeded", {
        output: worker.text.slice(0, previewChars),
        outputBytes: Buffer.byteLength(worker.text),
        ...(worker.answered ? { model: worker.answered } : {}),
      });
    } else run = fail(run, name, worker.state === "cancelled" ? "task_cancelled" : "task_error", worker.error ?? `The worker ${worker.state}.`);
    if (run.status === "running") advance(id);
    else if (run.status === "failed") {
      if (run.nodes.every((item) => item.state === "completed")) {
        // The last missing piece was delivered after a message; nothing is left that could call this run failed.
        emit(emit(run, { type: "run.resumed", generation: run.generation + 1 }), { type: "run.completed" });
        settle(id);
      } else options.onRevived(run, nodeOf(run, name));
    }
  }

  function resume(run: Run): Run {
    held.set(run.id, run);
    if (run.status !== "running") emit(run, { type: "run.resumed", generation: run.generation + 1 });
    advance(run.id);
    return held.get(run.id)!;
  }
  const foreignHolder = (run: Run) => run.holder !== undefined && heldElsewhere({ pid: run.holder, mark: run.holderMark, writtenAt: Date.parse(run.updatedAt) });
  function checkHolder(run: Run, code: string): void {
    if (foreignHolder(run)) throw new GraphError(code, `Run ${run.id} is held by another live process (${run.holder}).`);
  }

  /** Running nodes afresh while one of them answers a message would mix the results of two attempts. */
  function checkIdle(run: Run): void {
    const busy = atWork(run);
    if (runDone(run.status) && busy.length > 0)
      throw new GraphError("run_still_active", `At work again after a message: ${busy.join(", ")}. Wait until that has ended, or cancel the run, which stops only this work.`, busy);
  }

  function amended(run: Run, definition: Definition): Run {
    const shape = compile(definition, options.limits(), "invalid_amendment");
    checkModels(definition);
    if (definition.key !== run.key) throw new GraphError("invalid_amendment", `The key of a run stays the same: "${run.key}".`);
    const { changed, added, removed } = compare(run.definition, definition);
    const active = [...changed, ...removed].filter((id) => isActive(nodeOf(run, id).state));
    if (active.length > 0) throw new GraphError("amend_running_node", `At work and therefore not to be changed: ${active.join(", ")}.`, active);
    if (run.status === "running" || run.status === "pending") throw new GraphError("run_still_active", `Run ${run.id} is still at work. Amend it when it has settled.`);
    const again = new Set(dependents(definition, [...changed, ...added]));
    const diagnostics = [...run.diagnostics];
    const nodes = definition.nodes.map((input): GraphNode => {
      const old = run.nodes.find((node) => node.id === input.id);
      if (!old) return fresh(input, run.cwd, diagnostics);
      if (!again.has(input.id)) return old;
      return {
        ...renewed(old),
        state: "pending",
        execAttempt: old.execAttempt + 1,
        effectivePrompt: changed.includes(input.id) ? materialize(input, run.cwd, diagnostics) : old.effectivePrompt,
      };
    });
    for (const id of removed) {
      const { workerId } = nodeOf(run, id);
      if (workerId) options.workers().release(workerId);
    }
    return emit(run, {
      type: "definition.amended",
      amendment: {
        at: now(),
        previousFingerprint: run.fingerprint,
        fingerprint: fingerprint(definition),
        changed,
        added,
        invalidated: [...again].filter((id) => !added.includes(id)),
      },
      definition,
      shape,
      nodes,
      diagnostics,
    });
  }

  /** A node whose worker cannot be found again. In a run that had already ended nobody else would tell. */
  function lose(id: string, name: string, code: string, message: string): void {
    const run = fail(held.get(id)!, name, code, message);
    if (run.status === "failed") options.onRevived(run, nodeOf(run, name));
  }
  /** Looks at one node of a run that was cut off, and finds out what became of its worker. */
  function reconcile(id: string, name: string): void {
    const run = held.get(id)!;
    const { state, workerId, execAttempt } = nodeOf(run, name);
    if (state === "completed") emit(run, { type: "node.reused", node: name });
    if (!isActive(state)) return;
    if (!workerId) {
      change(run, name, "pending", "resumed");
      return;
    }
    if (!options.workers().get(workerId)) {
      lose(id, name, "resume_task_missing", `The record of worker ${workerId} is gone.`);
      return;
    }
    const result = options.workers().resume(workerId);
    if (result === "ended") fold(options.workers().get(workerId)!);
    else if (result === "never_started") {
      if (execAttempt < maxReadmissions && !runDone(run.status)) emit(run, { type: "node.retried", node: name, execAttempt: execAttempt + 1 });
      else lose(id, name, "task_lost", runDone(run.status) ? "The saved session of the worker is gone." : "The worker was lost before it began, several times in a row.");
    }
  }

  return {
    get,
    list,
    foreignHolder,
    onWorker({ kind, worker }: WorkerChange): void {
      if (kind === "state") {
        fold(worker);
        return;
      }
      const [owner, id = "", name = ""] = worker.owner.split(":");
      const run = owner === "graph" ? held.get(id) : undefined;
      const node = run?.nodes.find((item) => item.id === name && item.workerId === worker.id);
      if (run && node) options.onActivity(run, node, worker);
    },
    /** The same key with the same graph gives back the run that exists. */
    start(session: string, cwd: string, definition: Definition, begin = new Date()): { run: Run; reused: boolean } {
      const shape = compile(definition, options.limits());
      checkModels(definition);
      const mark = fingerprint(definition);
      const existing = list(session).find((run) => run.key === definition.key);
      if (existing && existing.fingerprint !== mark)
        throw new GraphError(
          "definition_conflict",
          `The key "${definition.key}" belongs to run ${existing.id}, which has a different graph. Amend that run, or choose a new key for a new one.`,
        );
      if (existing) return { run: existing, reused: true };
      checkCapacity(session);
      const diagnostics: Diagnostic[] = [];
      const at = begin.toISOString();
      const created: Run = {
        id: `dag_${randomUUID()}`,
        session,
        cwd,
        key: definition.key,
        name: definition.name,
        status: "pending",
        seq: 0,
        generation: 1,
        fingerprint: mark,
        definition,
        nodes: definition.nodes.map((node) => fresh(node, cwd, diagnostics)),
        ...shape,
        diagnostics,
        amendments: [],
        createdAt: at,
        updatedAt: at,
      };
      emit(emit(created, { type: "run.created", run: created }), { type: "run.started" });
      advance(created.id);
      return { run: held.get(created.id)!, reused: false };
    },
    /** In a run that has ended this stops the nodes that were spoken to again, and the run stays as it ended. */
    cancel(session: string, id: string, reason?: string): Run {
      let run = get(session, id);
      const over = runDone(run.status);
      if (over && atWork(run).length === 0) return run;
      checkHolder(run, "run_not_owned");
      stopping.add(id);
      try {
        const open = run.nodes.filter((node) => (over ? isActive(node.state) : !nodeDone(node.state)));
        for (const { workerId } of open) if (workerId) options.workers().cancel(workerId, reason ?? "The run was cancelled.");
        for (const node of open) run = change(run, node.id, "cancelled", "cancelled");
        if (!over) emit(run, { type: "run.cancelled", ...(reason ? { reason } : {}) });
      } finally {
        stopping.delete(id);
      }
      if (!over) settle(id);
      return held.get(id)!;
    },
    retry(session: string, id: string, nodeIds?: readonly string[], prompt?: string): Run {
      let run = get(session, id);
      if (run.status === "running" || run.status === "pending") throw new GraphError("run_still_active", `Run ${id} is still at work. Retry nodes when it has settled.`);
      checkHolder(run, "run_not_owned");
      checkIdle(run);
      if (prompt !== undefined && nodeIds?.length !== 1) throw new GraphError("invalid_arguments", "A new prompt can be given for exactly one node.");
      const targets = [...new Set(nodeIds ?? run.nodes.filter((node) => hasMissed(node.state)).map((node) => node.id))];
      if (targets.length === 0) throw new GraphError("node_not_retryable", `Run ${id} has no failed, cancelled or skipped node.`);
      for (const name of targets) {
        const { state } = nodeOf(run, name);
        if (state === "completed") throw new GraphError("node_not_retryable", `Node ${name} is completed. Amend the graph to run it again.`, [name]);
        if (!nodeDone(state)) throw new GraphError("node_not_retryable", `Node ${name} is ${state}; only failed, cancelled and skipped nodes can be retried.`, [name]);
        if (state !== "skipped") continue;
        // It would be skipped again at once as long as something before it has failed.
        const { definition } = run;
        const blocking = run.nodes
          .filter((item) => (item.state === "failed" || item.state === "cancelled") && !targets.includes(item.id) && dependents(definition, [item.id]).includes(name))
          .map((item) => item.id);
        if (blocking.length > 0)
          throw new GraphError("node_not_retryable", `Node ${name} was skipped because of ${blocking.join(", ")}. Retry those in the same call.`, [name, ...blocking]);
      }
      if (runDone(run.status)) checkCapacity(session, id);
      if (prompt !== undefined) run = amended(run, { ...run.definition, nodes: run.definition.nodes.map((node) => (node.id === targets[0] ? { ...node, prompt } : node)) });
      for (const name of targets) run = emit(run, { type: "node.retried", node: name, execAttempt: nodeOf(run, name).execAttempt + 1 });
      for (const name of dependents(run.definition, targets)) if (nodeOf(run, name).state === "skipped") run = change(run, name, "blocked", "retried");
      return resume(run);
    },
    amend(session: string, id: string, definition: Definition): Run {
      const run = get(session, id);
      if (run.status === "paused") checkHolder(run, "invalid_amendment");
      if (runDone(run.status)) checkHolder(run, "run_not_owned");
      checkIdle(run);
      if (runDone(run.status)) checkCapacity(session, id);
      return resume(amended(run, definition));
    },
    send(session: string, id: string, name: string, message: string): { delivery: "steer" | "revive" | "queued"; workerId: string } {
      const run = get(session, id);
      const { workerId } = nodeOf(run, name);
      if (run.status === "completed" || run.status === "cancelled")
        throw new GraphError("node_not_continuable", `Run ${id} is ${run.status}. ${run.status === "completed" ? "Amend it or start a new one." : "Retry the node to run it again."}`, [name]);
      checkHolder(run, "run_not_owned");
      if (!workerId) throw new GraphError("node_has_no_task", `Node ${name} has not been started, so nobody can read the message.`, [name]);
      held.set(id, run);
      let delivery: "steer" | "revive" | "queued";
      try {
        delivery = options.workers().send(workerId, message);
      } catch (error) {
        throw new GraphError("node_not_continuable", `Node ${name} cannot be reached: ${error instanceof Error ? error.message : String(error)} Retry the node to run it again.`, [name]);
      }
      const told = emit(held.get(id)!, { type: "node.steered", node: name, delivery });
      // Until it gets a place it waits like any other node.
      if (delivery === "revive" && nodeDone(nodeOf(told, name).state)) change(told, name, "scheduled", "revived");
      return { delivery, workerId };
    },
    /** Settles when the run has ended or was put to rest, or when the signal fires. */
    wait(session: string, id: string, signal?: AbortSignal): Promise<Run> {
      const run = get(session, id);
      if (runDone(run.status) || run.status === "paused" || signal?.aborted) return Promise.resolve(run);
      return new Promise((done) => {
        const waiting = waiters.get(id) ?? new Set<(run: Run) => void>();
        waiters.set(id, waiting);
        const stop = () => end(held.get(id) ?? run);
        const end = (value: Run) => {
          signal?.removeEventListener("abort", stop);
          waiting.delete(end);
          done(value);
        };
        waiting.add(end);
        signal?.addEventListener("abort", stop, { once: true });
      });
    },
    /** The session ends or gives way to another: everything unfinished is put to rest. */
    pause(reason: string): void {
      for (const run of [...held.values()]) {
        const over = runDone(run.status);
        if ((over && atWork(run).length === 0) || foreignHolder(run)) continue;
        options.workers().suspend(`graph:${run.id}:`);
        if (over) continue;
        emit(run, { type: "run.paused", reason });
        settle(run.id);
      }
      held.clear();
    },
    /**
     * Goes on with the unfinished runs of a session, and with nodes at work in runs that had ended. Those still held by a live process are returned: try them again
     * when it is gone. `from` is the session this one was forked from; its paused runs move here.
     */
    recover(session: string, from?: string): { resumed: Run[]; busy: Run[] } {
      const resumed: Run[] = [];
      const busy: Run[] = [];
      const found = store.list(session).filter((run) => (!runDone(run.status) || atWork(run).length > 0) && !held.has(run.id));
      for (const run of from === undefined || from === session ? [] : store.list(from)) {
        // Only a run that was put to rest, by a process that is gone or by this one, is free to be taken.
        if (run.status !== "paused" || run.holder === undefined || foreignHolder(run)) continue;
        store.move(run, session);
        for (const { workerId } of run.nodes) if (workerId) options.workers().claim(workerId);
        found.push(emit({ ...run, session }, { type: "run.adopted", session }));
      }
      for (const run of found) {
        if (foreignHolder(run)) {
          busy.push(run);
          continue;
        }
        held.set(run.id, run);
        if (runDone(run.status)) {
          emit(run, { type: "run.taken" });
          for (const name of atWork(run)) reconcile(run.id, name);
          resumed.push(held.get(run.id)!);
          continue;
        }
        // Nothing may start before every node has been looked at.
        if (run.status !== "paused") emit(run, { type: "run.paused", reason: "process_lost" });
        for (const node of run.nodes) reconcile(run.id, node.id);
        resumed.push(resume(held.get(run.id)!));
      }
      return { resumed, busy };
    },
  };
}
export type Runs = ReturnType<typeof createRuns>;
