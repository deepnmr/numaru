import type { ModelRef } from "../contract.ts";

export const nodeStates = ["pending", "blocked", "scheduled", "running", "completed", "failed", "cancelled", "skipped"] as const;
export type NodeState = (typeof nodeStates)[number];
export type RunStatus = "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";

/** A node as the caller wrote it. */
export interface NodeInput {
  id: string;
  prompt: string;
  label?: string;
  category?: string;
  subagent_type?: string;
  model?: string;
  dependsOn?: string[];
  task_summary?: string;
  description?: string;
  load_skills?: string[];
}
export interface Definition {
  key: string;
  name: string;
  nodes: NodeInput[];
}

export interface NodeError {
  code: string;
  message: string;
  at: string;
}
export interface GraphNode {
  id: string;
  state: NodeState;
  /** The prompt as it is sent, with the texts of its skills in front. Fixed when the node enters the run. */
  effectivePrompt: string;
  workerId?: string;
  /** How often a worker was attached. */
  attempt: number;
  /** How often the node was set to run afresh: by a retry, an amendment or a recovery. */
  execAttempt: number;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  error?: NodeError;
  /** Start of the result; the whole text is in the results folder. */
  output?: string;
  outputBytes?: number;
  model?: ModelRef;
  /** How often its worker's process died under it and the node was started again by itself. */
  infraRetries?: number;
}
export interface Amendment {
  at: string;
  previousFingerprint: string;
  fingerprint: string;
  changed: string[];
  added: string[];
  invalidated: string[];
}
export interface Diagnostic {
  kind: "missing_skill" | "journal_recovered" | "infra_retry";
  message: string;
  node?: string;
  at: string;
}
/** Words of the user for the nodes of a run they stopped. Changed freely until the run goes on, then sent and fixed. */
export interface Guidance {
  id: string;
  /** A node, or the whole run when left out. */
  node?: string;
  text: string;
  state: "draft" | "delivered" | "removed";
  createdAt: string;
  editedAt?: string;
  /** Workers it was sent to. Nodes that start later read it in their prompt. */
  sentTo: string[];
}
export interface Shape {
  waves: string[][];
  criticalPath: string[];
  bottlenecks: { node: string; blocks: number }[];
}
export interface Run extends Shape {
  id: string;
  session: string;
  cwd: string;
  key: string;
  name: string;
  status: RunStatus;
  /** Last event that is part of this record. */
  seq: number;
  generation: number;
  fingerprint: string;
  definition: Definition;
  nodes: GraphNode[];
  diagnostics: Diagnostic[];
  amendments: Amendment[];
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
  /** The user stopped it; it waits for resume and is not taken up by itself after a restart. */
  stoppedByUser?: boolean;
  guidance?: Guidance[];
  /** Process that runs the graph, or ran it last. */
  holder?: number;
  holderMark?: string;
}

export type RunEvent = { seq: number; at: string } & (
  | { type: "run.created"; run: Run }
  | { type: "run.started" }
  | { type: "run.paused"; reason: string }
  | { type: "run.resumed"; generation: number }
  | { type: "run.completed" }
  | { type: "run.failed"; error: NodeError & { node: string } }
  | { type: "run.cancelled"; reason?: string }
  | { type: "run.adopted"; session: string }
  /** A new process looks after a node that is at work in a run that had already ended. */
  | { type: "run.taken" }
  | { type: "wave.started"; wave: number; nodes: string[] }
  | { type: "wave.completed"; wave: number; nodes: string[] }
  | { type: "node.changed"; node: string; from: NodeState; to: NodeState; reason: string; error?: NodeError; output?: string; outputBytes?: number; model?: ModelRef }
  | { type: "node.attached"; node: string; workerId: string }
  | { type: "node.reused"; node: string }
  | { type: "node.retried"; node: string; execAttempt: number }
  /** The process of its worker died; the node starts again after a pause. */
  | { type: "node.infra_retry"; node: string; retry: number; error: NodeError }
  | { type: "node.steered"; node: string; delivery: "steer" | "revive" | "queued" }
  | { type: "guidance.changed"; guidance: Guidance }
  | { type: "definition.amended"; amendment: Amendment; definition: Definition; shape: Shape; nodes: GraphNode[]; diagnostics: Diagnostic[] }
);
type Without<T> = T extends unknown ? Omit<T, "seq" | "at"> : never;
export type RunEventInput = Without<RunEvent>;

export class GraphError extends Error {
  code: string;
  nodes: string[];
  constructor(code: string, message: string, nodes: string[] = []) {
    super(message);
    this.code = code;
    this.nodes = nodes;
  }
}

export const nodeDone = (state: NodeState) => state === "completed" || state === "failed" || state === "cancelled" || state === "skipped";
export const runDone = (status: RunStatus) => status === "completed" || status === "failed" || status === "cancelled";
