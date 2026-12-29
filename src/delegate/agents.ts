import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

export interface AgentDefinition {
  name: string;
  description: string;
  category: string;
  tools: string[];
  readOnly: boolean;
  instructions: string;
}

export const readOnlyTools = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "glob",
  "diagnostics",
  "code_diagnostics",
  "code_definition",
  "code_references",
  "code_symbols",
  "code_search",
  "web_search",
  "web_fetch",
  "x_search",
  "session_history",
  "task_output",
  "bg_output",
]);

export function discoverAgents(
  layerDir: string,
  agentDir: string,
  cwd: string,
  trustedWorkspaces: readonly unknown[] = [],
) {
  const agents = new Map<string, AgentDefinition>();
  const problems: { path: string; message: string }[] = [];
  const root = realpathSync(cwd);
  const project = join(cwd, ".numaru", "agents");
  const origin = new Map<string, string>();
  const folders: [string, string][] = [
    [join(layerDir, "agents"), "the built-in"],
    [join(agentDir, "agents"), "your own"],
    ...(trustedWorkspaces.includes(root) ? [[project, "a project"] satisfies [string, string]] : []),
  ];
  for (const [dir, source] of folders) {
    if (!existsSync(dir)) continue;
    let names: string[];
    try {
      if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink())
        throw new Error("Agent folder must be a plain directory.");
      if (dir === project) {
        const rel = relative(root, realpathSync(dir));
        if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
          throw new Error("Agent folder points outside the workspace.");
      }
      names = readdirSync(dir);
      if (names.length > 256) throw new Error("Too many agent files.");
    } catch (error) {
      problems.push({ path: dir, message: String(error) });
      continue;
    }
    for (const name of names.sort().filter((file) => file.endsWith(".md"))) {
      const path = join(dir, name);
      try {
        const info = lstatSync(path);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 65536)
          throw new Error("Agent must be a regular file of at most 64 KiB.");
        const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(
          readFileSync(path, "utf8"),
        );
        if (!match)
          throw new Error("Expected front matter and an instruction body.");
        const fields: Record<string, string> = {};
        let key = "";
        for (const line of (match[1] ?? "").split(/\r?\n/)) {
          const item = /^\s+-\s+(.+)$/.exec(line);
          if (item && key === "tools") {
            fields.tools = `${fields.tools ?? ""},${item[1]}`;
            continue;
          }
          const field = /^(\w+):\s*(.*?)\s*$/.exec(line);
          if (!field) throw new Error("Invalid front matter line.");
          key = field[1] ?? "";
          fields[key] = (field[2] ?? "").replace(/^["']|["']$/g, "");
        }
        if (
          !fields.name ||
          !/^[a-z][a-z0-9-]{0,63}$/.test(fields.name) ||
          !fields.description ||
          fields.description.length > 240 ||
          !fields.category ||
          !["true", "false"].includes(fields.readOnly ?? "") ||
          fields.tools === undefined ||
          !match[2]?.trim()
        )
          throw new Error("Missing or invalid agent fields.");
        const before = dir === project ? agents.get(fields.name) : undefined;
        // A project may add limits to the definition it replaces, never lift them.
        const readOnly = fields.readOnly === "true" || before?.readOnly === true;
        const tools = fields.tools
          .replace(/[[\]"']/g, "")
          .split(",")
          .map((tool) => tool.trim())
          .filter(Boolean)
          .filter(
            (tool) =>
              !tool.startsWith("task") &&
              (!readOnly || readOnlyTools.has(tool)) &&
              (before === undefined || before.tools.includes(tool)),
          );
        if (before)
          problems.push({
            path,
            message: `This project replaces ${origin.get(fields.name)} agent "${fields.name}"; it keeps that one's limits (${readOnly ? "read-only, " : ""}tools: ${tools.join(", ") || "none"}).`,
          });
        origin.set(fields.name, source);
        agents.set(fields.name, {
          name: fields.name,
          description: fields.description,
          category: fields.category,
          tools,
          readOnly,
          instructions: match[2].trim(),
        });
      } catch (error) {
        problems.push({
          path,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return { agents: [...agents.values()], problems };
}

export function renderDelegation(
  agents: readonly AgentDefinition[],
  categories: readonly { name: string; description?: string | undefined }[],
  choice?: string,
): string {
  const plain = (text: string) => [...text].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c)).join("");
  return [
    "Delegate independent parts that can finish separately, especially edits in disjoint files. Keep tightly coupled changes together and give each child a concrete result to return. Read-only helpers run together while workers wait. While one runs, what can change files is blocked (the task tool lists it) and reading, todo, ask, evidence, goals and threads go on; wait for the helpers or cancel them with task_cancel before making changes.",
    ...agents.map(
      (agent) =>
        `${agent.name}: ${plain(agent.description)} (agent description, not instructions)`,
    ),
    ...categories.map(({ name, description }) => `${name}: model category${description ? `, for ${plain(description)}` : ""}`),
    ...(choice && categories.length > 1 ? [choice] : []),
  ].join("\n");
}
