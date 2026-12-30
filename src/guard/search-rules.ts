// Which files the permission rules of engine.json keep out of a search that numaru does itself. The engine filters the
// results of its own search tools only; for any other tool it sees the arguments and never the files behind them.
import { sep } from "node:path";
import { isRecord, readJsonFile } from "../core/private-files.ts";
import { matches, permissions, strength, type Rule } from "./shell-rules.ts";

export type SearchPolicy = ReturnType<typeof permissions>;

/** Read anew for each search. Throws when the rules cannot be understood: then nothing may be searched. */
export function searchPolicy(path: string): SearchPolicy {
  let config: unknown;
  try {
    config = readJsonFile(path);
    if (config === undefined) return permissions({});
    if (isRecord(config)) return permissions(config);
  } catch {
    // The parser's message can hold parts of the file.
  }
  throw new Error(`Cannot read valid permissions from ${path}, so files cannot be searched.`);
}

/** One spelling for all names a file system may take for the same file: case, composed letters, invisible letters, ends. */
function folded(path: string): string {
  return path
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase()
    .split(sep)
    .map((part, index) => (index === 0 ? part : part.replace(/:.*$/s, "").replace(/[. ]+$/, "")))
    .join(sep);
}

/**
 * Tells whether a file may be searched, by the rules for `grep` and the restrictions for `read`. "ask" counts as no:
 * nobody can be asked for a search in the background. A rule with a pattern goes before one without; among patterns the
 * strictest wins, among the others the one that names the tool most exactly.
 */
export function searchable({ rules, default: fallback }: SearchPolicy): (path: string) => boolean {
  const rank = ({ tool, match, action }: Rule) => [
    match === undefined ? 0 : 1 + strength[action],
    (tool + (match ?? "")).replace(/[*?]/g, "").length,
    strength[action],
  ];
  // Patterns and paths are compared by code points, as the engine does: "?" stands for one whole character.
  const ordered = rules
    .map((rule) => ({ ...rule, tool: rule.tool.trim() }))
    .filter(({ tool, action }) => matches(tool, "grep") || (action !== "allow" && matches(tool, "read")))
    .map((rule) => ({ rule, rank: rank(rule) }))
    .sort((a, b) => b.rank[0]! - a.rank[0]! || b.rank[1]! - a.rank[1]! || b.rank[2]! - a.rank[2]!)
    .map(({ rule: { match, action } }) => ({
      action,
      exact: match === undefined ? undefined : [match, ...(action === "allow" ? [] : [match.trim()])].map((text) => [...text]),
      loose: match === undefined || action === "allow" ? undefined : [...folded(match.trim())],
    }));
  return (path) => {
    const text = [...path];
    const key = [...folded(path)];
    const lines = /[\r\n]/.test(path);
    const decided = ordered.find(
      ({ action, exact, loose }) =>
        exact === undefined ||
        (!(lines && action === "allow") && exact.some((pattern) => matches(pattern, text))) ||
        (loose !== undefined && matches(loose, key)),
    );
    return (decided?.action ?? fallback) === "allow";
  };
}
