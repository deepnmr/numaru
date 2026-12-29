// Checks a graph and works out its shape. Nothing here reads a clock, a file or a setting.
import { createHash } from "node:crypto";
import { GraphError, type Definition, type NodeInput, type Shape } from "./types.ts";

export interface Limits {
  maxNodes: number;
  maxPromptBytes: number;
}

/** A node id becomes a file name. */
const safeId = (id: string) => id !== "" && id !== "." && id !== ".." && id.length <= 100 && !/[/\\:\0]/.test(id);
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const dependencies = (node: NodeInput) => [...new Set(node.dependsOn ?? [])];

/** One circle of dependencies, in the order the nodes would have to run. */
function circle(nodes: ReadonlyMap<string, NodeInput>): string[] | undefined {
  const left = new Set(nodes.keys());
  for (let changed = true; changed; ) {
    changed = false;
    for (const id of left)
      if (dependencies(nodes.get(id)!).every((other) => !left.has(other))) {
        left.delete(id);
        changed = true;
      }
  }
  const [start] = [...left].sort(byName);
  if (start === undefined) return undefined;
  const path = [start];
  for (;;) {
    const next = dependencies(nodes.get(path.at(-1)!)!)
      .filter((id) => left.has(id))
      .sort(byName)[0]!;
    const at = path.indexOf(next);
    if (at >= 0) return [next, ...path.slice(at + 1).reverse(), next];
    path.push(next);
  }
}

export function compile(definition: Definition, limits: Limits, code = "invalid_definition"): Shape {
  const problems: string[] = [];
  const named = new Set<string>();
  const problem = (node: string | undefined, text: string) => {
    problems.push(node === undefined ? text : `node ${JSON.stringify(node)}: ${text}`);
    if (node !== undefined) named.add(node);
  };
  const { nodes } = definition;
  if (nodes.length === 0) problem(undefined, "the graph has no nodes");
  if (nodes.length > limits.maxNodes) problem(undefined, `${nodes.length} nodes are more than the ${limits.maxNodes} a run may have (setting graph.maxNodes)`);
  const known = new Map<string, NodeInput>();
  for (const node of nodes) {
    if (!safeId(node.id)) problem(node.id, 'the id must be a plain name of at most 100 characters without "/", "\\" or ":"');
    else if (known.has(node.id)) problem(node.id, "the id is used twice");
    else known.set(node.id, node);
    if (node.category !== undefined && node.subagent_type !== undefined) problem(node.id, "names a category and a subagent_type; choose one");
    if (node.category === undefined && node.subagent_type === undefined) problem(node.id, "needs a category or a subagent_type");
    if (node.category !== undefined && node.model !== undefined) problem(node.id, "a model can be given only with a subagent_type; a category brings its own");
    const bytes = Buffer.byteLength(node.prompt);
    if (bytes > limits.maxPromptBytes) problem(node.id, `the prompt has ${bytes} bytes, more than ${limits.maxPromptBytes} (setting graph.maxPromptBytes)`);
  }
  for (const node of known.values())
    for (const other of dependencies(node))
      if (other === node.id) problem(node.id, "depends on itself");
      else if (!known.has(other)) problem(node.id, `depends on ${JSON.stringify(other)}, which does not exist`);
  if (problems.length === 0) {
    const found = circle(known);
    if (found) {
      problem(undefined, `the dependencies run in a circle: ${found.join(" -> ")}`);
      for (const id of found) named.add(id);
    }
  }
  if (problems.length > 0) throw new GraphError(code, `The graph cannot run. ${problems.join("; ")}.`, [...named]);

  const depth = new Map<string, number>();
  const levelOf = (id: string): number => {
    let level = depth.get(id);
    if (level === undefined) depth.set(id, (level = Math.max(-1, ...dependencies(known.get(id)!).map(levelOf)) + 1));
    return level;
  };
  const waves: string[][] = [];
  for (const id of known.keys()) (waves[levelOf(id)] ??= []).push(id);

  const next = new Map<string, string[]>([...known.keys()].map((id) => [id, []]));
  for (const node of known.values()) for (const other of dependencies(node)) next.get(other)!.push(node.id);
  const paths = new Map<string, string[]>();
  const better = (a: string[], b: string[]) => b.length - a.length || byName(a.join("\0"), b.join("\0"));
  const longest = (id: string): string[] => {
    let path = paths.get(id);
    if (!path) paths.set(id, (path = [id, ...(next.get(id)!.map(longest).sort(better)[0] ?? [])]));
    return path;
  };
  return {
    waves,
    criticalPath: [...known.keys()].map(longest).sort(better)[0]!,
    bottlenecks: [...known.keys()].map((id) => ({ node: id, blocks: dependents(definition, [id]).length - 1 })).sort((a, b) => b.blocks - a.blocks || byName(a.node, b.node)),
  };
}

/** The given nodes and everything that waits for them, directly or not. */
export function dependents(definition: Definition, seeds: readonly string[]): string[] {
  const found = new Set(seeds);
  for (const id of found) for (const node of definition.nodes) if (node.dependsOn?.includes(id)) found.add(node.id);
  return [...found];
}

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/**
 * What makes a node the same node. The skills are left out on purpose: their texts are fixed when a node enters the
 * run, and a change of skills alone runs nothing again.
 */
const nodeMark = (node: NodeInput) =>
  hash([node.id, node.label ?? node.id, dependencies(node).sort(byName), node.prompt, node.category ?? null, node.subagent_type ?? null, node.model ?? null, node.task_summary ?? null, node.description ?? null]);
/** The first entry names how the graph is run; it changes when that does, so old runs are not taken for new ones. */
export const fingerprint = (definition: Definition) => hash(["frontier-1", definition.name, definition.nodes.map(nodeMark).sort(byName)]);

export function compare(before: Definition, after: Definition): { changed: string[]; added: string[]; removed: string[] } {
  const old = new Map(before.nodes.map((node) => [node.id, nodeMark(node)]));
  const now = new Set(after.nodes.map((node) => node.id));
  return {
    changed: after.nodes.filter((node) => old.has(node.id) && old.get(node.id) !== nodeMark(node)).map((node) => node.id),
    added: after.nodes.filter((node) => !old.has(node.id)).map((node) => node.id),
    removed: [...old.keys()].filter((id) => !now.has(id)),
  };
}

/** Advice about the prompts. It never keeps a graph from running. */
export function advice(definition: Definition): string[] {
  const notes: string[] = [];
  for (const { id, prompt } of definition.nodes) {
    const missing = ["TASK:", "STOP WHEN"].filter((mark) => !prompt.includes(mark));
    if (missing.length > 0) notes.push(`node ${id} does not say ${missing.join(" or ")}`);
  }
  const checks = /\b(?:verif(?:y|ier|ication)|audit|validat(?:e|ion)|qa)\b/i;
  if (definition.nodes.length > 1 && !definition.nodes.some((node) => checks.test(node.id) || checks.test(node.prompt)))
    notes.push("no node checks the work of the others, so run the check yourself when the run has ended; a node for it is worth it only when the check is long");
  return notes;
}
