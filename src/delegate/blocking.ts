// What the session may not do while a read-only helper runs: whatever can change files. Tools that only read or keep
// the state of the work (todo, ask, evidence, goals, threads, tool_search) go on.
import { onlyReads } from "./reading.ts";

const writers = new Set([
  "write",
  "edit",
  "apply_patch",
  "bg_run",
  "bg_input",
  "task_merge",
  "team_create",
  "session_open",
  "thread_create",
  "thread_handoff",
  "image_generate",
  "image_edit",
  "html_render",
  "record_fact",
]);
/** Tools of numaru and the engine that change no file, or only with the inputs checked below. */
const known = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "glob",
  "diagnostics",
  "bash",
  "memory",
  "monitor",
  "workflow",
  "browser",
  "task",
  "task_send",
  "task_output",
  "task_cancel",
  "task_create",
  "task_list",
  "task_get",
  "task_update",
  "team_delete",
  "todo",
  "ask",
  "evidence",
  "goal_status",
  "goal_set",
  "goal_update",
  "ulw_loop",
  "ulw_work",
  "tool_search",
  "bg_output",
  "bg_kill",
  "web_search",
  "web_fetch",
  "remote_read",
  "x_search",
  "screen",
  "session_list",
  "session_result",
  "session_history",
  "session_done",
]);
const prefixes = ["code_", "thread_"];

const starting: Record<string, { key: string; open: readonly string[] }> = {
  memory: { key: "op", open: ["read", "list", "search"] },
  monitor: { key: "op", open: ["file", "list", "stop"] },
  workflow: { key: "action", open: ["attach", "snapshot", "wait", "cancel", "library", "load"] },
  browser: { key: "op", open: ["snapshot", "status"] },
  screen: { key: "action", open: ["status", "close", "list", "tree", "locate", "menus", "capture", "wait"] },
};

export const blockedWhileReading =
  "write, edit, bash commands that do more than read, bg_run, bg_input, monitor commands, task_merge, memory changes, workflow start/retry/amend/send, team_create, session_open, thread_create, thread_handoff, image and html_render output, browser actions other than snapshot and status, screen actions other than looking and waiting, and tools of other extensions or MCP servers";

export function changesFiles(tool: string, input: Record<string, unknown>): boolean {
  if (writers.has(tool)) return true;
  if (tool === "bash") return typeof input.command !== "string" || !onlyReads(input.command);
  const rule = starting[tool];
  if (rule) return !rule.open.includes(String(input[rule.key]));
  // What numaru does not know may write anything.
  return !known.has(tool) && !prefixes.some((prefix) => tool.startsWith(prefix));
}
