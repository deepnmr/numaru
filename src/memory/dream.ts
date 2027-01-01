// What the dream job needs beyond a reflection: when it may run, which conversations it gets, how often files were
// read, and a check of the whole memory for broken places.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { withLockSync } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { headerPattern, headerProblem, underContract } from "./files.ts";
import { conversations, Journal, type Row } from "./journal.ts";
import type { Repo } from "./repo.ts";
import { partOf, type DreamSwitch, type Origin, type Part } from "./schedule.ts";

export interface DreamSettings {
  enabled: boolean;
  idleMinutes: number;
  minHoursBetween: number;
  shutdownLaunch: boolean;
  autoSelectMax: number;
  autoSelectMaxChars: number;
}
const minBytes = 8192;
/** A dream for a system/ that grew too large waits only this long after the last one, not a day. */
const pressureSpacingMs = 3_600_000;

export function lastDream(runtime: string): number | undefined {
  const saved = readJsonFile(join(runtime, "dream.json"));
  const at = isRecord(saved) ? Date.parse(String(saved.lastDreamAt)) : NaN;
  return Number.isFinite(at) ? at : undefined;
}
/**
 * What the settings say about dreams nobody asked for. A file that was not taken over, or has an error at or above the
 * switch, does not tell what the person wants, and the value in its place would be a guess.
 */
export function dreamSwitch({ enabled }: Pick<DreamSettings, "enabled">, { found, kept }: { found: readonly string[]; kept: boolean }): DreamSwitch {
  if (kept || found.some((problem) => !problem.startsWith("$.") || /^\$\.memory(?::|\.dream\b|\.projects\b)/.test(problem))) return "hold";
  return enabled ? "on" : "off";
}
/** Why an automatic dream does not run now. A dream the person asks for always may. */
export function dreamRefusal(origin: Origin, settings: DreamSettings, repo: Repo, now = Date.now()): string | undefined {
  if (origin === "manual") return undefined;
  const { runtime } = repo;
  if (!settings.enabled) return "dreams are turned off";
  if (origin === "shutdown" && !settings.shutdownLaunch) return "dreams at the end of a session are turned off";
  const last = lastDream(runtime);
  // A time ahead of the clock was written before the clock was set back; it says nothing about how long ago that was.
  if (last !== undefined && last <= now && now - last <= (origin === "pressure" ? pressureSpacingMs : settings.minHoursBetween * 3_600_000)) return "the last dream was too recent";
  if (origin !== "pressure" && conversations(runtime).reduce((sum, name) => sum + new Journal(runtime, name).backlog().bytes, 0) <= minBytes)
    return "too little has happened since";
  if (sameSincePutBack(repo)) return "the last dream had changes put back, and the notes are the same since";
  return undefined;
}
/**
 * A dream whose changes were put back would end the same way on the same notes. A state without the commit, or one git
 * cannot compare, holds nothing up.
 */
function sameSincePutBack(repo: Repo): boolean {
  const saved = readJsonFile(join(repo.runtime, "dream.json"));
  const at = isRecord(saved) ? saved.putBackAt : undefined;
  if (typeof at !== "string" || !/^[0-9a-f]{40,64}$/.test(at) || !repo.exists()) return false;
  try {
    return repo.run(["diff", "--quiet", at, "HEAD", "--"], { accept: "any", timeoutMs: 5000 }).code === 0;
  } catch {
    return false;
  }
}

export interface Choice {
  conversation: string;
  part: Part;
  score: number;
  steps: number;
  lastAt: number;
}
/** Text of a row as a search sees it. */
const words = (row: Row) => [row.text, row.name, row.arguments, row.result].filter(Boolean).join("\n").toLowerCase();

/**
 * Ranks the conversations with something left to reflect on. What matches the focus counts most; then come open steps,
 * recency (a week halves it and more), variety, a size that fits, and whether it is the current one.
 */
export function rankConversations(runtime: string, settings: DreamSettings, current: string | undefined, focus: string | undefined, only?: readonly string[], now = Date.now()): Choice[] {
  const terms = (focus ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const fits = settings.autoSelectMaxChars / settings.autoSelectMax;
  return (only ?? conversations(runtime))
    .flatMap((conversation) => {
      const journal = new Journal(runtime, conversation);
      const window = journal.window();
      if (!window) return [];
      const rows = journal.rows();
      const { steps } = journal.backlog();
      const lastAt = Date.parse(rows.at(-1)!.at) || 0;
      const part = partOf(window);
      const hits = terms.length ? rows.filter((row) => terms.every((term) => words(row).includes(term))).length : 0;
      const score =
        5 * Math.min(10, hits) +
        Math.min(50, steps) / 50 +
        Math.min(1, Math.exp(-Math.max(0, now - lastAt) / (168 * 3_600_000))) +
        Math.min(200, new Set(rows.map((row) => row.message)).size) / 200 +
        (part.bytes <= fits ? 1 : fits / part.bytes) +
        (conversation === current ? 1 : 0);
      return [{ conversation, part, score, steps, lastAt }];
    })
    .sort((a, b) => b.score - a.score || b.steps - a.steps || b.lastAt - a.lastAt || a.conversation.localeCompare(b.conversation));
}
/** Fills one run from the top of the ranking; what does not fit is passed over. */
export function pack(ranked: readonly Choice[], settings: Pick<DreamSettings, "autoSelectMax" | "autoSelectMaxChars">): Part[] {
  const parts: Part[] = [];
  let bytes = 0;
  for (const { part } of ranked) {
    if (parts.length >= settings.autoSelectMax) break;
    if (bytes + part.bytes > settings.autoSelectMaxChars) continue;
    bytes += part.bytes;
    parts.push(part);
  }
  // A single conversation larger than the limit is still better than none.
  return parts.length === 0 && ranked[0] ? [ranked[0].part] : parts;
}
export const recent = (runtime: string, count: number): string[] =>
  conversations(runtime)
    .map((name) => ({ name, at: new Journal(runtime, name).rows().at(-1)?.at ?? "" }))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, count)
    .map(({ name }) => name);

export type Usage = Record<string, { count: number; lastUsedAt: string }>;
export const usageFile = (runtime: string, kind: "memory" | "skills") => join(runtime, `${kind}-usage.json`);
export const readUsage = (runtime: string, kind: "memory" | "skills"): Usage => {
  try {
    const saved = readJsonFile(usageFile(runtime, kind));
    return isRecord(saved) ? (saved as Usage) : {};
  } catch {
    return {};
  }
};
/** Counts which memory files and skills are read, gathered for half a second at a time. */
export class UsageCounter {
  private waiting = { memory: new Map<string, number>(), skills: new Map<string, number>() };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private runtime: string;
  private repoDir: string;
  constructor(runtime: string, repoDir: string) {
    this.runtime = runtime;
    this.repoDir = repoDir;
  }
  read(path: string): void {
    const inside = relative(this.repoDir, path).split(sep);
    if (inside[0] === ".." || inside[0] === "" || ["system", ".git", ".tmp"].includes(inside[0]!)) return;
    const add = (map: Map<string, number>, name: string) => map.set(name, (map.get(name) ?? 0) + 1);
    add(this.waiting.memory, inside.join("/"));
    if (inside[0] === "skills" && inside[1]) add(this.waiting.skills, inside[1]);
    this.timer ??= setTimeout(() => this.flush(), 500);
    this.timer.unref();
  }
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const kind of ["memory", "skills"] as const) {
      const added = this.waiting[kind];
      if (added.size === 0) continue;
      this.waiting[kind] = new Map();
      ensurePrivateDir(this.runtime);
      withLockSync(
        `${usageFile(this.runtime, kind)}.lock`,
        () => {
          const usage = readUsage(this.runtime, kind);
          for (const [name, count] of added) usage[name] = { count: (usage[name]?.count ?? 0) + count, lastUsedAt: new Date().toISOString() };
          writePrivateFile(usageFile(this.runtime, kind), `${JSON.stringify(usage)}\n`);
        },
        { waitMs: 500 },
      );
    }
  }
}

export interface Issue {
  code: "link_dangling" | "frontmatter_invalid" | "content_duplicate" | "path_orphan" | "file_unreadable" | "system_pressure";
  path: string;
  detail: string;
}
const homes = ["system", "reference", "notes", "people", "skills"];

/** Links in the text, but not the ones shown as code. */
function links(body: string): { target: string; wiki: boolean }[] {
  const text = body.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*\s*$|$(?![\s\S]))/gm, "").replace(/(`+)[^`\n]*?\1/g, "");
  return [
    ...[...text.matchAll(/\[\[([^\]\n]+)\]\]/g)].map((match) => ({ target: match[1]!.split("|")[0]!, wiki: true })),
    ...[...text.matchAll(/(?<!!)\[[^\]\n]*\]\(<?([^)\s>]+)[^)\n]*\)/g)].map((match) => ({ target: match[1]!, wiki: false })),
  ].map(({ target, wiki }) => ({ target: target.split("#")[0]!.trim(), wiki }));
}

/** Looks over the files of a memory folder or worktree. Links are not followed. */
export function audit(dir: string, tokens?: { total: number; budget: number }): Issue[] {
  const files: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(join(dir, folder)).sort()) {
      if (name === ".git" || name === ".tmp") continue;
      const path = folder ? `${folder}/${name}` : name;
      const info = lstatSync(join(dir, path));
      if (info.isDirectory()) walk(path);
      else if (info.isFile()) files.push(path);
    }
  };
  if (existsSync(dir)) walk("");
  const known = new Set(files);
  const folders = new Set(files.flatMap((path) => path.split("/").slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join("/"))));
  const issues: Issue[] = [];
  const bodies = new Map<string, string>();
  for (const path of files.filter((name) => name.endsWith(".md"))) {
    const add = (code: Issue["code"], detail: string) => issues.push({ code, path, detail });
    if (!homes.includes(path.split("/")[0]!) && !["ARCHIVE.md", "README.md"].includes(path)) add("path_orphan", "lies outside the folders of the memory");
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(join(dir, path)));
    } catch {
      add("file_unreadable", "is not UTF-8 text");
      continue;
    }
    const problem = underContract(path) ? headerProblem(text) : undefined;
    if (problem) add("frontmatter_invalid", problem);
    const body = headerPattern.exec(text)?.[2] ?? text;
    if (body.trim()) {
      const sum = createHash("sha256").update(body).digest("hex");
      if (bodies.has(sum)) add("content_duplicate", `same text as ${bodies.get(sum)}`);
      else bodies.set(sum, path);
    }
    for (const { target, wiki } of links(body)) {
      if (!target || /^[a-z]+:/i.test(target) || target === "path") continue;
      const to = posix.normalize(wiki ? target : posix.join(posix.dirname(path), target)).replace(/\/$/, "");
      if (to.startsWith("..") || to.startsWith("/")) add("link_dangling", `${target} leads out of the memory`);
      else if (!known.has(to) && !folders.has(to) && !(wiki && known.has(`${to}.md`))) add("link_dangling", target);
    }
  }
  if (tokens && tokens.total >= 0.8 * tokens.budget) issues.push({ code: "system_pressure", path: "system/", detail: `${tokens.total} of ${tokens.budget} tokens` });
  return issues;
}
