// Graphs that are kept: a definition in a file, run again by its name. The key in the file is a base; every load gives
// it an ending, because the same key with the same graph would only return the run that exists.
import { existsSync, readdirSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { isRecord, readPrivateText } from "../core/private-files.ts";
import { GraphError, type Definition } from "./types.ts";

const maxFileBytes = 16 * 1024 * 1024;
const graphName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const nodeTexts = ["id", "prompt", "label", "category", "subagent_type", "model", "task_summary", "description"];
const nodeLists = ["dependsOn", "load_skills"];

export interface Places {
  /** Folders of NUMARU_DAG_LIBRARY. */
  listed: string | undefined;
  /** Undefined when the project is not trusted: a file in it could stand in for one of the user's. */
  project: string | undefined;
  user: string;
}

/** The folders in the order they are looked through; the first file with the name wins. */
export const libraryFolders = ({ listed, project, user }: Places): string[] => [
  ...(listed ?? "").split(delimiter).filter((folder) => isAbsolute(folder)),
  ...(project === undefined ? [] : [join(project, ".numaru", "dags")]),
  join(user, "dags"),
];

export interface SavedGraph {
  name: string;
  path: string;
  title: string;
  nodes: number;
  problem?: string;
}

const wrong = (path: string, text: string) => new GraphError("invalid_definition", `${path}: ${text}`);

/** A file does not pass the check that the engine makes on the arguments of a tool, so its shape is checked here. */
function readDefinition(path: string): Definition {
  let value: unknown;
  try {
    value = JSON.parse(readPrivateText(path, maxFileBytes));
  } catch (error) {
    throw wrong(path, error instanceof SyntaxError ? `is not valid JSON (${error.message})` : String(error instanceof Error ? error.message : error));
  }
  if (!isRecord(value)) throw wrong(path, "must hold an object with key, name and nodes");
  const text = (from: Record<string, unknown>, key: string, where: string) => {
    if (typeof from[key] !== "string" || !from[key].trim()) throw wrong(path, `${where} needs the text ${key}`);
  };
  text(value, "key", "the graph");
  text(value, "name", "the graph");
  if (!Array.isArray(value.nodes) || value.nodes.length === 0) throw wrong(path, "nodes must be a list with at least one node");
  for (const [index, node] of value.nodes.entries()) {
    const where = `node ${index + 1}`;
    if (!isRecord(node)) throw wrong(path, `${where} is not an object`);
    text(node, "id", where);
    text(node, "prompt", where);
    for (const [key, item] of Object.entries(node)) {
      if (nodeTexts.includes(key) ? typeof item === "string" : nodeLists.includes(key) && Array.isArray(item) && item.every((entry) => typeof entry === "string")) continue;
      throw wrong(path, `${where} has ${nodeTexts.includes(key) || nodeLists.includes(key) ? "a wrong value for" : "the unknown field"} ${JSON.stringify(key)}`);
    }
  }
  return { key: value.key as string, name: value.name as string, nodes: value.nodes as Definition["nodes"] };
}

function fill<T>(value: T, words: Readonly<Record<string, string>>): T {
  if (typeof value === "string") return value.replace(/\{\{(key|date|datetime)\}\}/g, (_all, word: string) => words[word]!) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => fill(item, words)) as T;
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item, words)])) as T;
  return value;
}

/** Without a suffix the time (UTC) is the ending, so every start is a new run. An empty suffix keeps the key. */
export function loadGraph(folders: readonly string[], name: string, suffix?: string, now = new Date()): { path: string; definition: Definition } {
  if (!graphName.test(name)) throw new GraphError("invalid_arguments", `"${name}" is no name of a saved graph: letters, digits, dot, dash and underscore only.`);
  const path = folders.map((folder) => join(folder, `${name}.json`)).find((file) => existsSync(file));
  if (path === undefined) throw new GraphError("graph_not_found", `There is no saved graph "${name}". Looked in: ${folders.join(", ")}. A project's .numaru/dags counts only when its folder is in trustedWorkspaces.`);
  const saved = readDefinition(path);
  const [day, time] = now.toISOString().slice(0, 19).replace(/[-:]/g, "").split("T") as [string, string];
  const datetime = `${day}-${time}`;
  const key = suffix === "" ? saved.key : `${saved.key}-${suffix ?? datetime}`;
  return { path, definition: { ...fill(saved, { key, date: day, datetime }), key } };
}

export function listGraphs(folders: readonly string[]): SavedGraph[] {
  const found = new Map<string, SavedGraph>();
  for (const folder of folders) {
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder).sort()) {
      const name = file.slice(0, -".json".length);
      if (!file.endsWith(".json") || !graphName.test(name) || found.has(name)) continue;
      const path = join(folder, file);
      try {
        const saved = readDefinition(path);
        found.set(name, { name, path, title: saved.name, nodes: saved.nodes.length });
      } catch (error) {
        found.set(name, { name, path, title: "", nodes: 0, problem: (error as Error).message });
      }
    }
  }
  return [...found.values()];
}
