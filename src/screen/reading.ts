import type { NodeInfo } from "./wire.ts";

/** The elements whose name, role or value holds the words, each with all its ancestors, in tree order. */
export function matching(nodes: NodeInfo[], query: string): NodeInfo[] {
  const words = query.toLowerCase();
  const byRef = new Map(nodes.map((n) => [n.ref, n]));
  const kept = new Set<string>();
  for (const n of nodes) {
    if (![n.name, n.role, n.value ?? ""].some((x) => x.toLowerCase().includes(words))) continue;
    for (let at: NodeInfo | undefined = n; at && !kept.has(at.ref); at = at.parent ? byRef.get(at.parent) : undefined) kept.add(at.ref);
  }
  return nodes.filter((n) => kept.has(n.ref));
}

/** `added` holds new and changed elements with their place in the new tree; the others keep their order. */
export type Diff = { added: (NodeInfo & { index: number })[]; removed: string[] };

/**
 * What changed since an earlier reading of the same window. It loses nothing only when the helper kept the
 * references of elements that stayed, so a diff without one shared reference is no diff.
 */
export function diff(before: NodeInfo[], now: NodeInfo[]): { diff: Diff } | { fallback: string } {
  const old = new Map(before.map((n) => [n.ref, JSON.stringify(n)]));
  const added = now.flatMap((n, index) => (old.get(n.ref) === JSON.stringify(n) ? [] : [{ ...n, index }]));
  if (before.length && now.length && !now.some((n) => old.has(n.ref))) return { fallback: "references_not_kept" };
  const present = new Set(now.map((n) => n.ref));
  const stayed = (list: NodeInfo[]) => list.filter((n) => old.has(n.ref) && present.has(n.ref)).map((n) => n.ref).join(" ");
  // Without the order of the elements that stayed, one diff would fit several trees.
  if (stayed(before) !== stayed(now)) return { fallback: "order_changed" };
  const result = { added, removed: before.filter((n) => !present.has(n.ref)).map((n) => n.ref) };
  return JSON.stringify(result).length < JSON.stringify(now).length ? { diff: result } : { fallback: "not_shorter" };
}

/** What a reader sees of a window, without the references, which a helper may make new on every reading. */
export function look(nodes: NodeInfo[]): string {
  const index = new Map(nodes.map((n, i) => [n.ref, i]));
  return JSON.stringify(nodes.map((n) => [n.role, n.name, n.value, n.states, n.bounds, n.actions, n.parent === undefined ? -1 : index.get(n.parent)]));
}

/** Element actions that only show, move or step a control; any other name is confirmed by the person first. */
export const plainActions = ["AXPress", "AXIncrement", "AXDecrement", "AXShowMenu", "AXScrollToVisible", "AXShowAlternateUI", "AXShowDefaultUI", "AXPick", "AXCancel", "AXRaise"];
