// The workflow tool: work with an order, drawn as a graph of nodes. Each node is a helper of its own. A run is written
// down step by step, so it can be repaired node by node and goes on after a restart.
import { closeSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import type { Context, FeatureModule, ToolResult } from "../contract.ts";
import { textResult } from "../contract.ts";
import { withCallSignal } from "../core/call-signal.ts";
import { isRecord } from "../core/private-files.ts";
import type { SkillsService, WaitingService, WorkersService } from "../services.ts";
import { trustedWorkspace } from "../shared.ts";
import { advice, compile } from "./compile.ts";
import { libraryFolders, listGraphs, loadGraph } from "./library.ts";
import { atWork, createRuns, type Runs } from "./runs.ts";
import { createGraphStore } from "./store.ts";
import { GraphError, runDone, type Definition, type GraphNode, type Run, type RunEvent } from "./types.ts";
import { detail, isOver, listLine, report, rows, snapshot, verdict } from "./view.ts";

interface Settings {
  maxNodes: number;
  maxRuns: number;
  maxPromptBytes: number;
  retentionDays: number;
  heartbeatMs: number;
  historyLimit: number;
  historyMax: number;
}
const actions = ["start", "attach", "snapshot", "wait", "cancel", "retry", "send", "amend", "stop", "resume", "guide", "library", "load"] as const;
const listed = 20;

/** The session a forked session came from, as its own file states it. */
export function forkedFrom(file: string | undefined): string | undefined {
  const head = (path: string): Record<string, unknown> | undefined => {
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const value: unknown = JSON.parse(buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, 0)).split("\n")[0]!);
      return isRecord(value) && value.type === "session" ? value : undefined;
    } finally {
      closeSync(fd);
    }
  };
  try {
    const parent = file && head(file)?.parentSession;
    const id = typeof parent === "string" ? head(parent)?.id : undefined;
    return typeof id === "string" ? id : undefined;
  } catch {
    // Without a readable origin the new session has only its own runs.
    return undefined;
  }
}

export const graph: FeatureModule = {
  name: "graph",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        maxNodes: { type: "integer", minimum: 1, maximum: 10000, description: "Nodes in one run" },
        maxRuns: { type: "integer", minimum: 1, maximum: 1000, description: "Unfinished runs of one session" },
        maxPromptBytes: { type: "integer", minimum: 1, maximum: 10485760, description: "Size of one node's prompt" },
        retentionDays: { type: "integer", minimum: 1, maximum: 3650, description: "Days a finished run is kept" },
        heartbeatMs: { type: "integer", minimum: 1000, maximum: 3600000, description: "Time between two signs of life for programs that watch runs" },
        historyLimit: { type: "integer", minimum: 1, maximum: 100000, description: "Events in one answer of graph.history" },
        historyMax: { type: "integer", minimum: 1, maximum: 100000, description: "Most events a program may ask for at once" },
      },
    },
    defaults: { maxNodes: 64, maxRuns: 16, maxPromptBytes: 262144, retentionDays: 7, heartbeatMs: 15000, historyLimit: 256, historyMax: 1000 },
  },
  setup(api, shared) {
    const settings = () => shared.settings<Settings>("graph");
    const store = createGraphStore(join(shared.configRoot(), "graph"));
    const workers = () => {
      if (!shared.hasService("workers")) throw new GraphError("unavailable", "Graphs need the workers feature, which is turned off.");
      return shared.service<WorkersService>("workers");
    };
    const workerOf = (node: GraphNode) => (node.workerId && shared.hasService("workers") ? workers().get(node.workerId) : undefined);
    const session = () => api.context().session;
    const sessionId = (): string => {
      const id = session().id();
      if (!id) throw new GraphError("run_not_owned", "This session has no id, so it cannot hold runs.");
      return id;
    };
    /** Runs of this session with work in flight, for the screen and for whoever asks whether work is in flight. */
    const active = new Map<string, Run>();
    let timers: ReturnType<typeof setInterval>[] = [];
    let updated: ReturnType<typeof setTimeout> | undefined;
    let ended = false;

    const wake = (text: string) => {
      if (!ended) session().sendMessage({ type: "graph-run", text, display: false }, { triggerTurn: true, deliverAs: "steer" });
    };
    function draw(context: Context = api.context()): void {
      if (context.mode !== "tui") return;
      const runs = [...active.values()];
      context.ui.setWidget("graph", runs.length === 0 ? undefined : (width: number) => runs.flatMap((run) => rows(run, workerOf, width)), { placement: "belowEditor" });
    }
    /** Watching programs get the whole set again, a moment after the last change. */
    const publish = () => {
      updated ??= setTimeout(() => {
        updated = undefined;
        draw();
        api.emit("graph_updated", { runs: [...active.values()].map((run) => snapshot(run, workerOf)) });
      }, 250);
      updated.unref();
    };
    function onEvent(event: RunEvent, run: Run): void {
      const rests = run.status === "paused" || (isOver(run) && atWork(run).length === 0);
      const stopped = rests && active.delete(run.id);
      if (!rests) active.set(run.id, run);
      // The graph itself is part of the snapshot; an event carries only what happened.
      const { type, seq, at } = event;
      api.emit("graph_event", {
        run_id: run.id,
        ...(type === "run.created" ? { type, seq, at, key: run.key, name: run.name, nodes: run.nodes.length } : type === "definition.amended" ? { ...event.amendment, type, seq, at } : event),
      });
      publish();
      if (type === "run.completed" || type === "run.failed" || type === "run.cancelled") {
        api.emit("graph_updated", { runs: [snapshot(run, workerOf)] });
        wake(verdict(run));
      } else if (stopped && isOver(run)) api.emit("graph_updated", { runs: [snapshot(run, workerOf)] });
    }
    const runs: Runs = createRuns({
      store,
      workers,
      limits: settings,
      skill: (name, cwd) => (shared.hasService("skills") ? shared.service<SkillsService>("skills").body(name, cwd) : undefined),
      onEvent,
      onActivity: (run, node, worker) =>
        api.emit("graph_activity", {
          run_id: run.id,
          node_id: node.id,
          task_id: worker.id,
          at: worker.lastActivityAt,
          activity: worker.activity,
          turns: worker.turns,
          tool_calls: worker.toolCalls,
        }),
      onRevived: (run, node) =>
        wake(
          `Node ${node.id} of graph run ${run.id} ${node.state} after your message. The run has already settled as ${run.status}; ${node.state === "completed" ? 'check the result, then workflow action "retry" continues the nodes that were skipped because of it' : 'read its error, then use workflow action "retry"'}.`,
        ),
    });
    if (shared.hasService("workers")) workers().onChange(runs.onWorker);
    shared.service<WaitingService>("waiting").register("graph", () => active.size);

    api.on("session_start", (event, context) => {
      ended = false;
      const id = context.session.id();
      if (!id || !shared.hasService("workers")) return;
      let busy: Run[] = [];
      const recover = (from?: string) => {
        const found = runs.recover(id, from);
        busy = found.busy;
        for (const run of found.resumed) if (atWork(run).length > 0) active.set(run.id, run);
        if (found.resumed.length > 0) publish();
        for (const run of found.resumed) context.ui.notify(`Graph run "${run.name}" goes on where it was stopped.`, "info");
      };
      recover(event.reason === "fork" ? forkedFrom(context.session.file()) : undefined);
      for (const timer of timers) clearInterval(timer);
      timers = [
        setInterval(() => {
          if (active.size > 0) draw();
          // The process that held a run may still be on its way out.
          if (busy.some((run) => !runs.foreignHolder(run))) recover();
        }, 1000),
        setInterval(() => {
          if (active.size > 0) api.emit("graph_heartbeat", { runs: [...active.keys()], at: new Date().toISOString() });
        }, settings().heartbeatMs),
      ];
      for (const timer of timers) timer.unref();
      setTimeout(() => {
        try {
          store.sweep(settings().retentionDays);
        } catch (error) {
          api.emit("graph_sweep_failed", { error: String(error) });
        }
      }, 0).unref();
    });
    api.on("session_shutdown", (_event, context) => {
      ended = true;
      for (const timer of timers) clearInterval(timer);
      timers = [];
      runs.pause("session_shutdown");
      clearTimeout(updated);
      updated = undefined;
      active.clear();
      draw(context);
    });

    const failure = (error: unknown): ToolResult => {
      if (error instanceof GraphError) return textResult(`${error.code}: ${error.message}`, { code: error.code, node_ids: error.nodes }, true);
      return textResult(error instanceof Error ? error.message : String(error), undefined, true);
    };
    const folders = (cwd: string) =>
      libraryFolders({ listed: process.env.NUMARU_DAG_LIBRARY, project: trustedWorkspace(api, cwd) ? cwd : undefined, user: shared.configRoot() });
    const savedList = (cwd: string) => {
      const found = listGraphs(folders(cwd));
      const lines = found.map((item) => `${item.name}: ${item.problem ? `cannot be used, ${item.problem}` : `${item.title}, ${item.nodes} nodes`} (${item.path})`);
      return { found, text: lines.join("\n") || `No saved graphs. Looked in: ${folders(cwd).join(", ")}.` };
    };
    const show = (run: Run, first = "") => textResult(`${first}${report(run, workerOf, (node) => store.resultPath(run, node))}`, snapshot(run, workerOf));
    const text = { type: "string", minLength: 1, maxLength: 1000 };
    const long = { type: "string", minLength: 1, maxLength: 10485760 };
    api.registerTool({
      name: "workflow",
      description: [
        "Run work that has an order as a graph. Every node is a helper of its own; it starts when all nodes in its dependsOn are completed, and nodes that do not depend on each other run side by side. Read the mass-ulw skill before the first graph.",
        "start takes a definition and returns at once with a run_id. You are woken when the run has ended, so do other work or end your turn instead of asking again and again. Starting the same key with the same graph returns the run that exists.",
        "snapshot shows every node with its result; attach does the same for a run you find again. wait also returns at once while the run is at work; only detach:false blocks until it has ended.",
        "Repair a run, do not start it anew: retry runs failed, cancelled and skipped nodes again and keeps the results of the others; send steers one running node, or continues one that has ended with all it knows; amend takes the whole corrected definition and runs only changed and new nodes and what depends on them. retry and amend need a run that has settled and no node of it at work again; cancel stops such a node too.",
        "stop puts a run at work to rest at the user's word: its helpers stop and keep what they did, and nothing goes on until resume. While it is stopped, guide adds words for the run or one node (node_id), changes one (guide_id with message) or takes it back (guide_id with remove:true); cancel with node_id cancels one node; retry only stages nodes. resume goes on where it stopped, and the guidance reaches the nodes at work as a message and those that start later in their prompt.",
        "A graph can be kept in a file and run by its name: library lists the kept ones, load checks one and shows it filled in without starting it, start with saved instead of definition runs it. The dag-library skill says how to write such a file.",
        "dependsOn is only an order. Nothing of one node is put into the prompt of the next, so let nodes hand over through files whose paths stand in both prompts.",
      ].join("\n"),
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: { type: "string", enum: [...actions] },
          run_id: { ...text, description: "From start; needed by every action on a run" },
          saved: { ...text, description: "Name of a kept graph, for load and start" },
          suffix: { type: "string", maxLength: 200, description: "Ending of the key of a kept graph. Left out: the time, so every start is a new run. The same suffix finds the same run again; an empty one keeps the key as it is written" },
          definition: {
            type: "object",
            additionalProperties: false,
            required: ["key", "name", "nodes"],
            description: "For start and amend",
            properties: {
              key: { ...text, description: "Names the run in this session; a new run needs a new key" },
              name: { ...text, description: "Shown to people" },
              nodes: {
                type: "array",
                minItems: 1,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["id", "prompt"],
                  properties: {
                    id: text,
                    prompt: { ...long, description: "All the helper gets to know, in English: TASK, DELIVERABLE, SCOPE, VERIFY, STOP WHEN" },
                    label: text,
                    category: { ...text, description: "Model category. Either this or subagent_type" },
                    subagent_type: { ...text, description: "Agent definition. Either this or category" },
                    model: { ...text, description: "provider/name, only together with subagent_type" },
                    dependsOn: { type: "array", items: text, description: "Ids of nodes that must be completed first" },
                    task_summary: text,
                    description: text,
                    load_skills: { type: "array", maxItems: 32, items: text, description: "Skills whose text is put before the prompt" },
                  },
                },
              },
            },
          },
          node_id: { ...text, description: "For send, for retry of one node, for guide and cancel on a stopped run" },
          guide_id: { ...text, description: "For guide: the guidance to change or remove" },
          remove: { type: "boolean", description: "For guide with guide_id: take the guidance back" },
          node_ids: { type: "array", minItems: 1, items: text, description: "For retry; left out, everything that did not complete is retried" },
          prompt: { ...long, description: "For retry of one node: its new prompt" },
          message: { type: "string", minLength: 1, maxLength: 100000, description: "For send and guide" },
          reason: { ...text, description: "For cancel" },
          detach: { type: "boolean", description: "For wait; false blocks until the run has ended" },
        },
      },
      execute: (args, context) => withCallSignal(context.signal, async () => {
        try {
          const id = sessionId();
          const need = (name: string): string => {
            const value = args[name];
            if (typeof value !== "string" || !value.trim()) throw new GraphError("invalid_arguments", `Action ${String(args.action)} needs ${name}.`);
            return value.trim();
          };
          const begin = new Date();
          const kept = (at = begin) => loadGraph(folders(session().cwd()), need("saved"), typeof args.suffix === "string" ? args.suffix : undefined, at);
          const definition = (): Definition => {
            if (args.action === "start" && args.saved !== undefined) {
              if (args.definition !== undefined) throw new GraphError("invalid_arguments", "Give saved or definition, not both.");
              const filled = kept().definition;
              // The marks for the time stand for the moment the run began, so asking for it again finds the same graph.
              const existing = runs.list(id).find((run) => run.key === filled.key);
              return existing ? { ...kept(new Date(existing.createdAt)).definition, key: filled.key } : filled;
            }
            if (!isRecord(args.definition)) throw new GraphError("invalid_arguments", `Action ${String(args.action)} needs a definition with key, name and nodes.`);
            return args.definition as unknown as Definition;
          };
          switch (args.action) {
            case "start": {
              workers();
              const given = definition();
              const { run, reused } = runs.start(id, session().cwd(), given, begin);
              if (reused) return show(run, `This key already has a run with the same graph; nothing was started. ${runDone(run.status) ? "Use retry or amend to move it on.\n" : "\n"}`);
              const notes = advice(given);
              return show(run, notes.length === 0 ? "" : `The run was started. Advice, to act on only where it names a real gap: ${notes.join("; ")}.\n`);
            }
            case "library": {
              const { found, text: lines } = savedList(session().cwd());
              return textResult(lines, { graphs: found });
            }
            case "load": {
              const { path, definition: filled } = kept();
              const { waves } = compile(filled, settings());
              return textResult(`${path} can run: ${filled.nodes.length} nodes in ${waves.length} waves. Nothing was started.\n${JSON.stringify(filled, null, 1)}`, { path, definition: filled, waves });
            }
            case "attach":
            case "snapshot":
              return show(runs.get(id, need("run_id")));
            case "wait": {
              const run = runs.get(id, need("run_id"));
              if (args.detach === false) return show(await runs.wait(id, run.id, context.signal));
              return show(run, runDone(run.status) ? "" : "Still at work. You are woken when the run has ended.\n");
            }
            case "cancel":
              return show(runs.cancel(id, need("run_id"), typeof args.reason === "string" ? args.reason : undefined, typeof args.node_id === "string" ? args.node_id : undefined));
            case "stop":
              return show(runs.stop(id, need("run_id")), "Stopped. Its helpers keep what they did; guide it, then resume it.\n");
            case "resume":
              return show(runs.resume(id, need("run_id")), "Going on.\n");
            case "guide": {
              const guidance = runs.guide(id, need("run_id"), {
                ...(typeof args.message === "string" ? { text: args.message } : {}),
                ...(typeof args.node_id === "string" ? { node: args.node_id } : {}),
                ...(typeof args.guide_id === "string" ? { guidance: args.guide_id } : {}),
                ...(args.remove === true ? { remove: true } : {}),
              });
              return textResult(
                `Guidance ${guidance.id} for ${guidance.node === undefined ? "the whole run" : `node ${guidance.node}`} is ${guidance.state === "removed" ? "taken back" : "kept"}; it is sent when the run goes on.`,
                { run_id: args.run_id, guidance },
              );
            }
            case "retry": {
              if (args.node_id !== undefined && args.node_ids !== undefined) throw new GraphError("invalid_arguments", "Give node_id or node_ids, not both.");
              const nodes = typeof args.node_id === "string" ? [args.node_id] : Array.isArray(args.node_ids) ? args.node_ids.map(String) : undefined;
              return show(runs.retry(id, need("run_id"), nodes, typeof args.prompt === "string" ? args.prompt : undefined));
            }
            case "send": {
              const node = need("node_id");
              const { delivery, workerId } = runs.send(id, need("run_id"), node, need("message"));
              const how = { steer: "is at work and gets it during its turn", revive: "had ended and goes on with it", queued: "has not begun yet and gets it at the start" };
              return textResult(`Sent. Node ${node} ${how[delivery]}.`, { run_id: args.run_id, node_id: node, task_id: workerId, delivery });
            }
            case "amend":
              return show(runs.amend(id, need("run_id"), definition()));
            default:
              throw new GraphError("invalid_arguments", `Unknown action. Actions: ${actions.join(", ")}.`);
          }
        } catch (error) {
          return failure(error);
        }
      }),
    });
    api.registerCommand("dag", {
      description: "List the graph runs of this session, or show one run wave by wave: /dag <run id>. /dag saved lists the kept graphs.",
      run(args, context) {
        const wanted = args.trim().split(/\s+/)[0];
        const id = context.session.id();
        const found = id ? runs.list(id) : [];
        if (wanted === "saved") {
          context.ui.notify(savedList(context.cwd).text, "info");
          return;
        }
        if (!wanted) {
          context.ui.notify(found.slice(0, listed).map(listLine).join("\n") || "This session has no graph runs.", "info");
          return;
        }
        const matches = found.filter((run) => run.id === wanted || run.id.startsWith(wanted) || run.id.startsWith(`dag_${wanted}`));
        if (matches.length === 1) context.ui.notify(detail(matches[0]!, workerOf), "info");
        else context.ui.notify(matches.length === 0 ? `This session has no graph run "${wanted}".` : `Several runs begin with "${wanted}".`, "warning");
      },
    });

    const asked = (params: unknown) => (isRecord(params) ? params : {});
    api.registerRpc("graph.list", () => runs.list(sessionId()).map((run) => ({ ...snapshot(run, workerOf), nodes: undefined })));
    api.registerRpc("graph.snapshot", (params) => snapshot(runs.get(sessionId(), String(asked(params).run_id)), workerOf));
    api.registerRpc("graph.history", (params) => {
      const { run_id: id, since, limit, types } = asked(params);
      const run = runs.get(sessionId(), String(id));
      const { historyLimit, historyMax } = settings();
      const most = Math.min(historyMax, typeof limit === "number" && limit > 0 ? Math.floor(limit) : historyLimit);
      const from = typeof since === "number" ? since : 0;
      const events = store.events(run.session, run.id).filter((event) => event.seq > from && (!Array.isArray(types) || types.includes(event.type)));
      return { events: events.slice(0, most), head_seq: run.seq, has_more: events.length > most };
    });
  },
};
