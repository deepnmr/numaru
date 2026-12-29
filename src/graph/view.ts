// Runs as text: for the model, for the screen and for programs that watch.
import type { WorkerRecord } from "../services.ts";
import { nodeDone, runDone, type GraphNode, type NodeInput, type NodeState, type Run, type RunStatus } from "./types.ts";

export type WorkerOf = (node: GraphNode) => WorkerRecord | undefined;
/** A worker that has written nothing for this long is named. It may still be at work in one long command. */
const quietMs = 600_000;
const mostRows = 12;

const icons: Record<NodeState, string> = {
  running: "▶",
  scheduled: "◔",
  pending: "◌",
  blocked: "⊟",
  completed: "✓",
  failed: "✗",
  cancelled: "⊘",
  skipped: "⊘",
};
const rank: Record<NodeState, number> = { running: 0, scheduled: 1, blocked: 1, pending: 1, failed: 2, completed: 3, skipped: 4, cancelled: 4 };

const flat = (text: string) =>
  [...text.replace(/\s+/g, " ").trim()].filter((sign) => sign.charCodeAt(0) >= 32 && sign.charCodeAt(0) !== 127).join("");
const clip = (text: string, length: number) => {
  const signs = [...flat(text)];
  return signs.length <= length ? signs.join("") : `${signs.slice(0, Math.max(0, length - 1)).join("")}…`;
};
export const inputOf = (run: Run, id: string): NodeInput | undefined => run.definition.nodes.find((node) => node.id === id);
const labelOf = (run: Run, node: GraphNode) => inputOf(run, node.id)?.label ?? node.id;
const routeOf = (run: Run, node: GraphNode) => {
  const input = inputOf(run, node.id);
  return input?.category === undefined ? `agent:${input?.subagent_type ?? "?"}` : `category:${input.category}`;
};
function span(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function counts(run: Run): Record<NodeState | "total", number> {
  const result = { total: run.nodes.length, pending: 0, blocked: 0, scheduled: 0, running: 0, completed: 0, failed: 0, cancelled: 0, skipped: 0 };
  for (const node of run.nodes) result[node.state]++;
  return result;
}
export function countText(run: Run): string {
  const { total, completed, ...rest } = counts(run);
  return [`${completed}/${total} completed`, ...(["running", "scheduled", "failed", "cancelled", "skipped"] as const).filter((state) => rest[state] > 0).map((state) => `${rest[state]} ${state}`)].join(", ");
}

/** What a run looks like from outside. Prompts and skill texts stay in the record. */
export function snapshot(run: Run, workerOf: WorkerOf) {
  return {
    run_id: run.id,
    key: run.key,
    name: run.name,
    status: run.status,
    generation: run.generation,
    last_seq: run.seq,
    created_at: run.createdAt,
    updated_at: run.updatedAt,
    started_at: run.startedAt,
    completed_at: run.completedAt,
    counts: counts(run),
    waves: run.waves,
    critical_path: run.criticalPath,
    bottlenecks: run.bottlenecks.filter((item) => item.blocks > 0).slice(0, 5),
    diagnostics: run.diagnostics,
    ...(run.stoppedByUser ? { stopped_by_user: true } : {}),
    ...(run.guidance?.length ? { guidance: run.guidance } : {}),
    amend_count: run.amendments.length,
    nodes: run.nodes.map((node) => {
      const input = inputOf(run, node.id);
      const worker = isLive(node.state) ? workerOf(node) : undefined;
      return {
        id: node.id,
        label: input?.label,
        state: node.state,
        category: input?.category,
        subagent_type: input?.subagent_type,
        depends_on: input?.dependsOn ?? [],
        attempt: node.attempt,
        task_id: node.workerId,
        model: node.model && `${node.model.provider}/${node.model.id}`,
        started_at: node.startedAt,
        completed_at: node.completedAt,
        error: node.error,
        output: node.output,
        output_bytes: node.outputBytes,
        last_activity_at: worker?.lastActivityAt,
        activity: worker?.activity,
      };
    }),
  };
}
const isLive = (state: NodeState) => state === "scheduled" || state === "running";

/** The state of a run for the model: short for what is as expected, full where something is to be read. */
export function report(run: Run, workerOf: WorkerOf, resultPath: (node: string) => string, now = Date.now()): string {
  const lines = [`Run ${run.id} "${flat(run.name)}" is ${run.status}${run.stoppedByUser ? " (stopped by the user; resume goes on)" : ""}: ${countText(run)}.`];
  for (const node of run.nodes) {
    const worker = isLive(node.state) ? workerOf(node) : undefined;
    const last = worker?.lastActivityAt ? now - Date.parse(worker.lastActivityAt) : undefined;
    const parts = [
      node.state,
      ...(node.workerId ? [`task ${node.workerId}`] : []),
      ...(node.attempt > 1 ? [`attempt ${node.attempt}`] : []),
      ...(last === undefined ? [] : [last >= quietMs ? `QUIET for ${span(last)}, which may be one long command` : `last sign of life ${span(last)} ago`]),
    ];
    lines.push(`- ${node.id}: ${parts.join(", ")}`);
    if (node.error) lines.push(`  error ${node.error.code}: ${clip(node.error.message, 1000)}`);
    if (node.state !== "completed") continue;
    if (!node.outputBytes) lines.push("  The worker returned NOTHING. Do not take this node for done before you have looked.");
    else {
      lines.push(`  output (${node.outputBytes} bytes, whole text in ${resultPath(node.id)}):`);
      lines.push(...(node.output ?? "").split("\n").map((line) => `  | ${line}`));
    }
  }
  for (const { message, node } of run.diagnostics) lines.push(`note${node ? ` on ${node}` : ""}: ${message}`);
  for (const item of run.guidance ?? [])
    if (item.state !== "removed") lines.push(`guidance ${item.id} (${item.state}) for ${item.node ?? "the whole run"}: ${clip(item.text, 300)}`);
  return lines.join("\n");
}

function elapsed(node: GraphNode, now: number): string | undefined {
  if (node.startedAt) return span((nodeDone(node.state) && node.completedAt ? Date.parse(node.completedAt) : now) - Date.parse(node.startedAt));
  return nodeDone(node.state) ? undefined : `waiting ${span(now - Date.parse(node.createdAt))}`;
}
/** Rows for the area below the input line. Every running node is shown; the others share what room is left. */
export function rows(run: Run, workerOf: WorkerOf, width: number, now = Date.now()): string[] {
  const open = run.waves.findIndex((wave) => wave.some((id) => !nodeDone(run.nodes.find((node) => node.id === id)!.state)));
  const head = `${run.status === "paused" ? "·" : "▶"} ${clip(run.name, 32)} ${run.status} wave ${open < 0 ? run.waves.length : open + 1}/${run.waves.length} ${countText(run)}`;
  const time = (node: GraphNode) => Date.parse(node.completedAt ?? node.startedAt ?? node.createdAt);
  const sorted = [...run.nodes].sort((a, b) => rank[a.state] - rank[b.state] || (a.state === "running" ? time(a) - time(b) : nodeDone(a.state) ? time(b) - time(a) : 0));
  const shown = sorted.slice(0, Math.max(mostRows, counts(run).running));
  const lines = shown.map((node) => {
    const activity = isLive(node.state) && width >= 60 ? workerOf(node)?.activity : undefined;
    return [
      `  ${icons[node.state]} ${clip(labelOf(run, node), 32)}`,
      clip(routeOf(run, node), 32),
      ...(node.attempt > 1 ? [`x${node.attempt}`] : []),
      ...(activity ? [clip(activity, Math.max(8, width - 90))] : []),
      elapsed(node, now),
    ]
      .filter(Boolean)
      .join(" · ");
  });
  if (sorted.length > shown.length) lines.push(`  +${sorted.length - shown.length} more`);
  return [head, ...lines].map((line) => {
    const signs = [...line];
    return signs.length <= width ? line : `${signs.slice(0, width - 1).join("")}…`;
  });
}

export const listLine = (run: Run) => `${clip(run.name, 60)} (${run.id}) ${run.status} ${countText(run)}`;

/** One run wave by wave, for the /dag command. */
export function detail(run: Run, workerOf: WorkerOf): string {
  const lines = [`${listLine(run)}, ${run.waves.length} waves${run.amendments.length > 0 ? `, amended x${run.amendments.length}` : ""}`];
  for (const [index, wave] of run.waves.entries()) {
    lines.push(`wave ${index + 1}/${run.waves.length}`);
    for (const id of wave) {
      const node = run.nodes.find((item) => item.id === id)!;
      const model = node.model ?? workerOf(node)?.model;
      const after = inputOf(run, id)?.dependsOn ?? [];
      lines.push(
        [
          ` ${icons[node.state]} ${clip(labelOf(run, node), 60)}`,
          node.state,
          routeOf(run, node),
          ...(model ? [`${model.provider}/${model.id}`] : []),
          ...(node.attempt > 1 ? [`x${node.attempt}`] : []),
          ...(node.startedAt && node.completedAt ? [elapsed(node, 0)!] : []),
          ...(after.length > 0 ? [`after ${after.join(", ")}`] : []),
          ...(run.criticalPath.includes(id) ? ["*critical*"] : []),
          ...(node.error ? [`${node.error.code}: ${clip(node.error.message, 200)}`] : []),
        ].join("  "),
      );
    }
  }
  lines.push(`critical path: ${run.criticalPath.join(" -> ")}`);
  for (const { node, blocks } of run.bottlenecks.filter((item) => item.blocks > 0).slice(0, 5)) lines.push(`${node} holds up ${blocks}`);
  return lines.join("\n");
}

/** Only a failed run still takes messages for its nodes; in any other that has ended they are corrected by an amendment. */
const doubt = (status: RunStatus) => `A finished node is a claim, not a proof. Before you build on this run:
1. Take each node's prompt and list what it owed: files, checks, answers.
2. Look for yourself. Open the files it says it changed and run the checks it says pass. A summary proves nothing.
3. Compare both ways: what was owed and is missing, and what was done although nobody asked for it.
${status === "failed" ? 'Send a node back with exact corrections (workflow action "send"; "retry" when it cannot be reached)' : 'Correct a node by workflow action "amend" with the whole definition and a new prompt for that node'} until your own check passes.`;

/** The message that wakes the session when a run has ended. */
export function verdict(run: Run): string {
  const failed = run.waves.flat().map((id) => run.nodes.find((node) => node.id === id)!).find((node) => node.state === "failed");
  const { completed, failed: bad, cancelled, skipped, total } = counts(run);
  return [
    `Graph run "${flat(run.name)}" (${run.id}) ${run.status}: ${completed} completed, ${bad} failed, ${cancelled} cancelled, ${skipped} skipped of ${total}. Read the results with workflow action "snapshot".`,
    ...(failed ? [`First failure at ${failed.id}, ${failed.error?.code}: ${clip(failed.error?.message ?? "", 500)}`] : []),
    ...(run.status === "completed" || completed > 0 ? ["", doubt(run.status)] : []),
  ].join("\n");
}
export const isOver = (run: Run) => runDone(run.status);
