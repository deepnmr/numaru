// Which plan a session is working through, and what is left of it. The checkboxes in the plan file are the truth.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord } from "../core/private-files.ts";
import { folderName, locked, projectDir, UlwError, writeState } from "./store.ts";

export interface Checklist {
  total: number;
  completed: number;
  blocked: number;
  remaining: number;
  next: string | undefined;
  /** The rows marked `[~]`, as they stand in the plan. */
  gaps: string[];
}
export interface Work {
  id: string;
  plan: string;
  name: string;
  status: "active" | "paused" | "completed" | "abandoned";
  sessions: string[];
  startedAt: string;
  updatedAt: string;
  staleSince?: string;
  /** Session files of the sessions that took the work up: each line they write is activity. */
  transcripts?: string[];
  worktree?: string;
  /** One check at the end instead of one for every row. */
  light?: boolean;
  /** Rows that were still blocked when the plan was closed: it was delivered in part. */
  unmet?: string[];
}
interface Works {
  revision: number;
  works: Work[];
}

const todoHeading = /^##\s+TODOs(?:\s+#+)?\s*$/i;
const finalHeading = /^##\s+Final Verification Wave(?:\s+#+)?\s*$/i;

/**
 * Top-level checkboxes only. With a TODOs or Final Verification Wave heading just the numbered rows below those
 * headings count (`1.`, `T2.1a`, `F1`); a plan that uses neither is counted by its plain checkboxes.
 * `[~]` is blocked: neither done nor work that is left.
 */
export function readChecklist(markdown: string): Checklist {
  const all: [string, string][] = [];
  const numbered: [string, string][] = [];
  let section = "";
  let structured = false;
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    if (fence !== undefined) {
      // A closing fence carries nothing after its marks; "```js" inside a fence is text.
      const mark = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
      continue;
    }
    const opening = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (opening && !(opening[1]![0] === "`" && opening[2]!.includes("`"))) {
      fence = opening[1];
      continue;
    }
    if (/^#{1,2}(?:\s|$)/.test(line)) {
      section = todoHeading.test(line) ? "todo" : finalHeading.test(line) ? "final" : "";
      structured ||= section !== "";
      continue;
    }
    const row = /^[-*][ \t]*\[[ \t]*([xX~]?)[ \t]*\][ \t]+(.+)$/.exec(line);
    if (!row) continue;
    const entry: [string, string] = [row[1]!.toLowerCase(), row[2]!.trim()];
    all.push(entry);
    const label = section === "todo" ? /^(?:[1-9]\d*|T[1-9]\d*(?:\.[1-9]\d*[a-z]?)?)(?:\.|\s)/i : /^[FH][1-9]\d*(?:\.[1-9]\d*[a-z]?)?(?:\.|\s)/i;
    if (section && label.test(entry[1])) numbered.push(entry);
  }
  const rows = structured && numbered.length > 0 ? numbered : all;
  const state = (mark: string) => rows.filter((row) => row[0] === mark).length;
  return {
    total: rows.length,
    completed: state("x"),
    blocked: state("~"),
    remaining: state(""),
    next: rows.find((row) => row[0] === "")?.[1],
    gaps: rows.filter((row) => row[0] === "~").map((row) => row[1]),
  };
}

const defaultStaleMs = 6 * 60 * 60 * 1000;
export const staleVariable = "NUMARU_ULW_STALE_WORK_MS";

/** Quiet time after which a work counts as left behind by a session that died. */
export function staleAfter(env: Record<string, string | undefined> = process.env): number {
  const value = Number(env[staleVariable]?.trim() || Number.NaN);
  return Number.isFinite(value) && value > 0 ? value : defaultStaleMs;
}

/** The latest sign of life: the record itself or a line in the file of a session that works on it. A date in the future counts. */
function lastActivity(work: Work): number {
  const files = (work.transcripts ?? []).map((path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Number.NaN);
  const times = [Date.parse(work.updatedAt), Date.parse(work.startedAt), ...files].filter((time) => !Number.isNaN(time));
  return times.length === 0 ? Number.NaN : Math.max(...times);
}

/** Pauses every active work that shows no activity for too long, and returns those. */
function demote(state: Works, at: string): Work[] {
  const limit = staleAfter();
  const stale = state.works.filter((item) => {
    const last = lastActivity(item);
    return item.status === "active" && (Number.isNaN(last) || Date.parse(at) - last >= limit);
  });
  for (const item of stale) Object.assign(item, { status: "paused", staleSince: at });
  return stale;
}

export function createWorks(cwd: string, sessionId: string | undefined, sessionFile?: string) {
  const file = join(cwd, ".numaru", "ulw-execute", "works.json");
  const session = folderName(sessionId);
  const load = (): Works => {
    if (!existsSync(file)) return { revision: 0, works: [] };
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(data) || !Array.isArray(data.works)) throw new UlwError("ULW_WORKS_INVALID", `Unreadable: ${file}`);
    return data as unknown as Works;
  };
  const checklist = (work: Work): Checklist => {
    const path = resolve(cwd, work.plan);
    return readChecklist(existsSync(path) ? readFileSync(path, "utf8") : "");
  };

  function plans(): string[] {
    const found: string[] = [];
    for (const dir of [".numaru/plans", ".omo/plans"])
      if (existsSync(join(cwd, dir)))
        for (const name of readdirSync(join(cwd, dir)))
          if (name.endsWith(".md") && !name.endsWith(".research.md")) found.push(`${dir}/${name}`);
    return found.sort((a, b) => statSync(join(cwd, b)).mtimeMs - statSync(join(cwd, a)).mtimeMs);
  }

  function pick(name: string): string {
    const direct = resolve(cwd, name);
    const matches = existsSync(direct) && statSync(direct).isFile() ? [relative(cwd, direct)] : plans().filter((plan) => basename(plan, ".md") === name);
    const chosen = matches.length > 0 ? matches : plans().filter((plan) => basename(plan).includes(name));
    if (chosen.length !== 1)
      throw new UlwError(chosen.length === 0 ? "ULW_PLAN_MISSING" : "ULW_PLAN_AMBIGUOUS", `${chosen.length === 0 ? "No plan" : "Several plans"} for "${name}". Plans: ${(chosen.length ? chosen : plans()).join(", ") || "none"}`);
    const real = relative(realpathSync(cwd), realpathSync(join(cwd, chosen[0]!)));
    if (real.startsWith(`..${sep}`) || isAbsolute(real)) throw new UlwError("ULW_PATH_INVALID", "The plan must be inside the project.");
    return chosen[0]!;
  }

  async function change(run: (state: Works) => { work: Work; kind: string; message?: string; unmet?: string[] }): Promise<Work> {
    const dir = projectDir(cwd, "ulw-execute");
    return locked(dir, () => {
      const state = load();
      const at = new Date().toISOString();
      // A session that died leaves its work active for ever; six quiet hours pause it until somebody takes it up.
      const stale = demote(state, at);
      const { work, kind, message, unmet } = run(state);
      work.updatedAt = at;
      writeState(dir, "works.json", state, [
        ...stale.filter((item) => item !== work).map((item) => ({ at, kind: "work_stale", work: item.id })),
        { at, kind, work: work.id, plan: work.plan, session, light: work.light, message, unmet },
      ]);
      return work;
    });
  }
  const mine = (state: Works) =>
    state.works.findLast((work) => session !== undefined && work.sessions.includes(session) && (work.status === "active" || (work.status === "paused" && work.staleSince !== undefined)));

  /** The state as the next change will find it. Reading writes nothing: the change does that under the lock. */
  const view = (): Works => {
    const state = load();
    demote(state, new Date().toISOString());
    return state;
  };

  return {
    plans,
    list: () => view().works.map((work) => ({ ...work, checklist: checklist(work) })),
    /** The work of this session that is not finished, with what is left. */
    current(): { work: Work; checklist: Checklist } | undefined {
      const work = mine(view());
      return work && { work, checklist: checklist(work) };
    },
    start(plan: string, worktree?: string, light?: boolean): Promise<Work> {
      if (session === undefined) throw new UlwError("ULW_SESSION_REQUIRED", "This session has no id.");
      const path = pick(plan);
      if (readChecklist(readFileSync(join(cwd, path), "utf8")).total === 0)
        throw new UlwError("ULW_PLAN_INVALID", `${path} has no top-level checkboxes ("- [ ] 1. ..."), so its progress cannot be followed.`);
      if (worktree !== undefined && !(isAbsolute(worktree) && existsSync(worktree))) throw new UlwError("ULW_PATH_INVALID", "worktree must be an existing absolute path.");
      return change((state) => {
        for (const other of state.works) if (other.plan !== path && other.status === "active" && other.sessions.includes(session)) other.status = "paused";
        let work = state.works.find((item) => item.plan === path && item.status !== "completed" && item.status !== "abandoned");
        const kind = work ? "work_resumed" : "work_started";
        if (!work) {
          const at = new Date().toISOString();
          work = { id: `${basename(path, ".md")}-${Date.now().toString(36)}`, plan: path, name: basename(path, ".md"), status: "active", sessions: [], startedAt: at, updatedAt: at };
          state.works.push(work);
        }
        work.status = "active";
        delete work.staleSince;
        if (!work.sessions.includes(session)) work.sessions.push(session);
        if (sessionFile !== undefined && !work.transcripts?.includes(sessionFile)) work.transcripts = [...(work.transcripts ?? []), sessionFile];
        if (worktree !== undefined) work.worktree = worktree;
        if (light === true) work.light = true;
        else if (light === false) delete work.light;
        return { work, kind };
      });
    },
    set(status: "paused" | "completed" | "abandoned", message?: string): Promise<Work> {
      return change((state) => {
        const work = mine(state);
        if (!work) throw new UlwError("ULW_WORK_MISSING", "This session has no plan in progress.");
        const { remaining, gaps } = checklist(work);
        if (status === "completed" && remaining > 0) throw new UlwError("ULW_WORK_OPEN", `${remaining} checkbox(es) are still open in ${work.plan}.`);
        const unmet = status === "completed" && gaps.length > 0 ? gaps : undefined;
        work.status = status;
        delete work.staleSince;
        if (unmet) work.unmet = unmet;
        return { work, kind: `work_${status}`, ...(message ? { message } : {}), ...(unmet ? { unmet } : {}) };
      });
    },
    note(message: string): Promise<Work> {
      return change((state) => {
        const work = mine(state);
        if (!work) throw new UlwError("ULW_WORK_MISSING", "This session has no plan in progress.");
        return { work, kind: "note", message };
      });
    },
  };
}
