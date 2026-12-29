// How an event changes a run. The live run and one read back from its log go through the same function.
import { nodeDone, type GraphNode, type Run, type RunEvent } from "./types.ts";

/** A node whose worker's process dies is started again this often by itself. */
export const infraRetries = 2;

/** A node without the outcome of its last attempt. */
export function cleared(node: GraphNode): GraphNode {
  const { error: _error, output: _output, outputBytes: _bytes, completedAt: _completed, startedAt: _started, model: _model, ...rest } = node;
  return rest;
}

/** A node that is to run afresh. Its last worker belongs to an earlier attempt and must neither be heard nor spoken to. */
export function renewed(node: GraphNode): GraphNode {
  const { workerId: _worker, ...rest } = cleared(node);
  return rest;
}

export function reduce(before: Run | undefined, event: RunEvent): Run {
  if (event.type === "run.created") return { ...event.run, seq: event.seq };
  if (!before) throw new Error("the log does not begin with the creation of the run");
  const run: Run = { ...before, seq: event.seq, updatedAt: event.at };
  const edit = (id: string, change: (node: GraphNode) => GraphNode) => {
    run.nodes = run.nodes.map((node) => (node.id === id ? change(node) : node));
  };
  switch (event.type) {
    case "run.started":
      run.status = "running";
      run.startedAt ??= event.at;
      break;
    case "run.paused":
      run.status = "paused";
      if (event.reason === "user_stop") run.stoppedByUser = true;
      break;
    case "run.resumed":
      run.status = "running";
      delete run.stoppedByUser;
      run.generation = event.generation;
      delete run.completedAt;
      break;
    case "run.completed":
      run.status = "completed";
      run.completedAt = event.at;
      break;
    case "run.failed":
      run.status = "failed";
      run.completedAt = event.at;
      break;
    case "run.cancelled":
      run.status = "cancelled";
      run.completedAt = event.at;
      break;
    case "run.adopted":
      run.session = event.session;
      break;
    case "node.changed":
      edit(event.node, (node) => {
        // A finished node that runs again starts with a clean slate.
        const next = { ...(nodeDone(node.state) ? cleared(node) : node), state: event.to };
        if (event.to === "running") next.startedAt ??= event.at;
        if (nodeDone(event.to)) next.completedAt = event.at;
        if (event.error) next.error = event.error;
        if (event.output !== undefined) next.output = event.output;
        if (event.outputBytes !== undefined) next.outputBytes = event.outputBytes;
        if (event.model) next.model = event.model;
        return next;
      });
      break;
    case "node.attached":
      edit(event.node, (node) => ({ ...node, workerId: event.workerId, attempt: node.attempt + 1 }));
      break;
    case "node.infra_retry":
      edit(event.node, (node) => ({ ...renewed(node), state: "scheduled", infraRetries: event.retry }));
      run.diagnostics = [...run.diagnostics, { kind: "infra_retry", node: event.node, message: `retried after infra failure (${event.retry}/${infraRetries}): ${event.error.message}`, at: event.at }];
      break;
    case "node.retried":
      edit(event.node, (node) => ({ ...renewed(node), state: "pending", execAttempt: event.execAttempt }));
      break;
    case "guidance.changed":
      run.guidance = [...(run.guidance ?? []).filter((item) => item.id !== event.guidance.id), event.guidance];
      break;
    case "definition.amended":
      Object.assign(run, event.shape, {
        name: event.definition.name,
        definition: event.definition,
        fingerprint: event.amendment.fingerprint,
        nodes: event.nodes,
        diagnostics: event.diagnostics,
        amendments: [...run.amendments, event.amendment],
      });
      break;
    default:
      // Waves, reused and steered nodes are told to listeners; they change nothing in the record.
      break;
  }
  return run;
}
