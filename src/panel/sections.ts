// The lines of the panel. Every section returns nothing when it has nothing to say, so that a quiet session has a short one.
import type { Goal, KibitzerState, MemoryState } from "../services.ts";
import type { ChangedFile, GitState } from "./git.ts";
import { bar, clean, cut, duration, money, pad, tokens, widthOf, wrapText } from "./text.ts";
import type { Quota, UsageEntry } from "./usage.ts";

export type Color = "accent" | "muted" | "warning" | "error" | "success";
export interface Row {
  text: string;
  color?: Color | undefined;
}
export const sectionNames = ["session", "goal", "context", "usage", "agents", "tools", "files", "memory"] as const;
export type SectionName = (typeof sectionNames)[number];

export interface Helper {
  id: string;
  name: string;
  state: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  startedAt: number;
  finishedAt?: number | undefined;
  activity?: string | undefined;
  turns?: number | undefined;
  model?: string | undefined;
}
/** How far the ulw-loop run of the goal is. */
export interface RunState {
  goals: number;
  complete: number;
  open: number;
  working?: string | undefined;
  runnable: boolean;
}
/** A claim of an answer that no check of the session supports. */
export interface Unchecked {
  sentence: string;
  reason?: string | undefined;
}
export interface Facts {
  now: number;
  startedAt: number;
  cwd: string;
  home: string;
  model?: string | undefined;
  totals: { input: number; output: number; cost: number; cacheShare?: number | undefined };
  /** Tokens of the last request; undefined until one was answered after the start or a compaction. */
  context?: number | undefined;
  window?: number | undefined;
  goal?: { goal: Goal; paused: boolean; automaticTurns: number; tokens?: number | undefined; run?: RunState | undefined } | undefined;
  unchecked?: readonly Unchecked[] | undefined;
  helpers: readonly Helper[];
  tools: readonly { name: string; detail: string }[];
  git?: GitState | undefined;
  memory?: MemoryState | undefined;
  kibitzer?: KibitzerState | undefined;
  usage?: Readonly<Record<string, UsageEntry>> | undefined;
}

const labelWidth = 8;
const objectiveRows = 2;
const toolRows = 6;
const fileRows = 8;
const codes: Record<Color, string> = { accent: "36", muted: "2", warning: "33", error: "31", success: "32" };

/** One finished line of exactly `width` cells. */
export function draw({ text, color }: Row, width: number): string {
  const line = pad(cut(clean(text), width), width);
  return color ? `\u001b[${codes[color]}m${line}\u001b[0m` : line;
}

const heading = (name: string, summary = ""): Row => ({ text: summary ? `${name}  ${summary}` : name, color: "accent" });
const field = (label: string, value: string, color?: Color): Row => ({ text: `${pad(cut(label, labelWidth - 1), labelWidth)}${value}`, color });
const gauge = (label: string, percent: number, width: number, color: Color = "accent"): Row => field(label, `${bar(percent / 100, width - labelWidth - 5)} ${Math.round(percent)}%`, color);
const ago = (at: string, now: number) => `${duration(now - Date.parse(at))} ago`;

const sections: Record<SectionName, (facts: Facts, width: number) => Row[]> = {
  session({ model, totals, startedAt, now, unchecked = [] }) {
    const used = totals.input + totals.output;
    return [
      heading("SESSION", used > 0 ? `${money(totals.cost)} · ${tokens(used)}` : ""),
      ...(model ? [field("model", model.slice(model.lastIndexOf("/") + 1))] : []),
      field("elapsed", duration(now - startedAt), "muted"),
      ...(used > 0 ? [field("tokens", `in ${tokens(totals.input)} · out ${tokens(totals.output)}`, "muted")] : []),
      ...(used > 0 && totals.cacheShare !== undefined ? [field("cache", `${Math.round(totals.cacheShare * 100)}% hit`, "muted")] : []),
      ...(unchecked.length > 0 ? [field("claims", `${unchecked.length} without a check`, "warning")] : []),
    ];
  },
  goal({ goal: state, now }, width) {
    if (!state) return [];
    const { goal, paused, automaticTurns, tokens: spent = 0, run } = state;
    const label = goal.state === "active" && paused ? "paused" : goal.state;
    const color: Color = label === "active" ? "accent" : label === "blocked" ? "warning" : label === "complete" ? "success" : "muted";
    return [
      { text: `GOAL  ${label}${label === "active" ? ` · ${duration(now - Date.parse(goal.createdAt))}` : ""}`, color },
      ...objective(goal.objective, width),
      ...(run ? runRows(run) : []),
      ...(spent > 0 ? [field("tokens", `${tokens(spent)} excl. cache`, "muted")] : []),
      ...(automaticTurns > 0 ? [field("loops", `${automaticTurns} by itself`, "muted")] : []),
    ];
  },
  context({ context, window }, width) {
    if (context === undefined) return [];
    if (!window) return [heading("CONTEXT", tokens(context))];
    const percent = (context / window) * 100;
    return [heading("CONTEXT", `${tokens(context)}/${tokens(window)}`), gauge("used", percent, width, percent >= 90 ? "warning" : "accent")];
  },
  usage({ usage = {}, now }, width) {
    const entries = Object.entries(usage).filter(([, { windows, error }]) => windows.length > 0 || error);
    if (entries.length === 0) return [];
    const latest = Math.max(...entries.map(([, { updatedAt }]) => updatedAt ?? 0));
    const left = Math.max(0, ...entries.flatMap(([, { windows }]) => windows.map(({ resetsAt }) => widthOf(untilReset(resetsAt, now)))));
    return [
      heading("USAGE", latest > 0 ? `${duration(now - latest)} ago` : ""),
      ...entries.flatMap(([name, { windows, error, retryAt }]): Row[] => [
        ...(entries.length > 1 ? [{ text: name, color: "muted" as const }] : []),
        ...windows.slice(0, 4).map((quota) => quotaRow(quota, now, width, left)),
        ...(error ? [{ text: `${error}${retryAt ? ` · again in ${duration(retryAt - now)}` : ""}`, color: windows.length > 0 ? ("muted" as const) : ("warning" as const) }] : []),
      ]),
    ];
  },
  agents({ helpers, now }) {
    if (helpers.length === 0) return [];
    const busy = helpers.filter(active).length;
    return [
      heading("AGENTS", [busy > 0 ? `${busy} running` : "", `${helpers.length - busy} done`].filter(Boolean).join(" · ")),
      ...helpers.map((helper) => ({
        text: [`${marks[helper.state][0]} ${helper.name}`, duration((helper.finishedAt ?? now) - helper.startedAt), helper.state === "running" ? helper.activity : ""].filter(Boolean).join("  "),
        color: marks[helper.state][1],
      })),
    ];
  },
  tools({ tools }) {
    if (tools.length === 0) return [];
    const hidden = Math.max(0, tools.length - toolRows);
    return [heading("TOOLS", hidden > 0 ? `${tools.length} · +${hidden} earlier` : String(tools.length)), ...tools.slice(hidden).map(({ name, detail }) => ({ text: detail ? `${name}  ${detail}` : name, color: "muted" as const }))];
  },
  files({ git }) {
    if (!git || git.files.length === 0) return [];
    const hidden = Math.max(0, git.files.length - fileRows);
    return [heading("FILES", `${git.files.length} changed${hidden > 0 ? ` · +${hidden} more` : ""}`), ...git.files.slice(0, fileRows).map((file) => ({ text: fileLabel(file, true), color: fileColor(file.state) }))];
  },
  memory({ memory, kibitzer, now }) {
    if (!memory) return [];
    const { identity, streak, parkedAt, nextProbeAt, factsQueued } = memory;
    const wait = Date.parse(nextProbeAt ?? "") - now;
    const recall = kibitzer ? [kibitzer.waiting > 0 ? `${kibitzer.waiting} waiting` : "", kibitzer.surfaced > 0 ? `${kibitzer.surfaced} surfaced` : ""].filter(Boolean).join(" · ") : "";
    return [
      heading("MEMORY", identity),
      ...(parkedAt ? [field("reflect", `paused · ${wait > 0 ? `next try in ${duration(wait)}` : "next try is due"}`, "warning")] : streak > 0 ? [field("reflect", `${streak} failed`, "muted")] : []),
      ...(kibitzer?.lastWakeAt ? [field("kibitz", `${kibitzer.wakes} wakes · ${kibitzer.lastFailed ? "failed " : ""}${ago(kibitzer.lastWakeAt, now)}`, kibitzer.lastFailed ? "warning" : "muted")] : []),
      ...(factsQueued > 0 ? [field("facts", `${factsQueued} queued`, "muted")] : []),
      ...(recall ? [field("recall", recall, "muted")] : []),
    ];
  },
};

const marks: Record<Helper["state"], [string, Color | undefined]> = {
  queued: ["◦", "muted"],
  running: ["●", undefined],
  completed: ["✓", "muted"],
  failed: ["✗", "error"],
  cancelled: ["-", "muted"],
  interrupted: ["-", "muted"],
};
export const active = ({ state }: Helper): boolean => state === "queued" || state === "running";

function runRows({ goals, complete, open, working, runnable }: RunState): Row[] {
  const stuck = !runnable && complete < goals;
  return [
    field("run", `${complete}/${goals} goals · ${open} criteria open`, stuck ? "warning" : "muted"),
    ...(working ? [field("now", working, "muted")] : stuck ? [field("now", "it waits for you", "warning")] : []),
  ];
}
/** Two lines of the objective; /side-panel-show has all of it. */
function objective(text: string, width: number): Row[] {
  const lines = wrapText(text, width);
  return lines.length <= objectiveRows ? lines.map((line) => ({ text: line })) : [...lines.slice(0, objectiveRows - 1), `${lines[objectiveRows - 1]} ${lines[objectiveRows]}`].map((line) => ({ text: line }));
}

function untilReset(at: number | undefined, now: number): string {
  if (at === undefined) return "";
  if (at <= now) return "now";
  if (at - now < 86_400_000) return duration(at - now).replace(/^(\d+m)\d\d$/, "$1");
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getDay()]} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
function quotaRow({ label, percent, resetsAt, lengthMs }: Quota, now: number, width: number, left: number): Row {
  // Where even use would stand now: a bar that is ahead of it will not last.
  const rest = (resetsAt ?? 0) - now;
  const mark = lengthMs && rest > 0 && rest <= lengthMs ? 1 - rest / lengthMs : undefined;
  const line = `${bar(percent / 100, width - labelWidth - 5 - (left > 0 ? left + 2 : 0), mark)} ${`${Math.round(percent)}%`.padStart(4)}  ${untilReset(resetsAt, now)}`;
  return field(label, line.trimEnd(), percent >= 90 ? "warning" : "accent");
}

export function fileLabel({ state, path, added, removed }: ChangedFile, short = false): string {
  // A new folder ends with a slash, which stays.
  const name = short ? path.slice(path.lastIndexOf("/", path.length - 2) + 1) : path;
  return clean(`${state} ${name}${added === undefined && removed === undefined ? "" : `  +${added ?? 0}/-${removed ?? 0}`}`);
}
function fileColor(state: string): Color | undefined {
  if (state === "??") return "muted";
  if (state.includes("U") || state === "AA" || state === "DD") return "error";
  return state[1] === " " ? "success" : undefined;
}

/** The whole panel as blocks of rows, one per section, and the line that says where the session works. */
export function blocks(facts: Facts, on: Readonly<Partial<Record<SectionName, boolean>>>, width: number): Row[][] {
  const { cwd, home, git } = facts;
  const folder = cwd === home || cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd;
  const branch = git?.branch ? ` · ${clean(git.branch)}` : "";
  const place = widthOf(branch) + 4 > width ? cut(folder, width, true) : `${cut(clean(folder), width - widthOf(branch), true)}${branch}`;
  return [...sectionNames.filter((name) => on[name]).map((name) => sections[name](facts, width)), [{ text: place, color: "muted" as const }]].filter((rows) => rows.length > 0);
}

const gap = 2;
export const minColumn = 32;
export const maxColumn = 80;
/** `26%` of the screen or a number of columns, within bounds that can be read. */
export function columnWidth(wanted: string, screen: number): number {
  const amount = Number.parseInt(wanted, 10);
  return Math.min(screen, maxColumn, Math.max(minColumn, wanted.endsWith("%") ? Math.floor((screen * amount) / 100) : amount));
}

function inColumns(all: readonly Row[][], count: number): Row[][] {
  const fill = (height: number) => {
    const columns: Row[][] = [[]];
    for (const block of all) {
      const column = columns.at(-1)!;
      if (column.length === 0) column.push(...block);
      else if (column.length + 1 + block.length <= height) column.push({ text: "" }, ...block);
      else columns.push([...block]);
    }
    return columns;
  };
  if (count === 1) return fill(Infinity);
  for (let height = Math.max(...all.map((block) => block.length)); ; height++) {
    const columns = fill(height);
    if (columns.length <= count) return columns;
  }
}

/**
 * Puts the blocks into columns side by side, in their order, as low as possible. A narrow screen has one column of the
 * whole width. When that is higher than `maxRows` the columns become as small as they may be, and what is still too much
 * is cut off: the conversation needs its place.
 */
export function layout(facts: Facts, options: { sections: Readonly<Partial<Record<SectionName, boolean>>>; width: string; minColumns: number }, screen: number, maxRows: number): string[] {
  const drawn = (count: number, width: number) => {
    const columns = inColumns(blocks(facts, options.sections, width), count);
    const height = Math.max(...columns.map((column) => column.length));
    return Array.from({ length: height }, (_, i) => columns.map((column) => draw(column[i] ?? { text: "" }, width)).join(" ".repeat(gap)));
  };
  const fitting = (width: number) => Math.max(1, Math.floor((screen + gap) / (width + gap)));
  const width = screen < options.minColumns ? screen : columnWidth(options.width, screen);
  let lines = drawn(fitting(width), width);
  if (lines.length > maxRows && fitting(minColumn) > fitting(width)) {
    const count = fitting(minColumn);
    lines = drawn(count, Math.floor((screen + gap) / count) - gap);
  }
  if (lines.length <= maxRows) return lines;
  return [...lines.slice(0, maxRows - 1), draw({ text: `... ${lines.length - maxRows + 1} more lines; panel.sections switches sections off`, color: "muted" }, screen)];
}
