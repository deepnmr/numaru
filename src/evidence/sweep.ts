// Old proof in a project: screenshots, pictures, handoffs and the folders of finished work go once nothing in them
// changed for a while. Nothing is removed through a link, in the home folder or numaru's own, by two sessions at once,
// or while some work can still use it.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { tryLock } from "../core/lock.ts";
import { isRecord } from "../core/private-files.ts";

export const proofFolders = ["screenshots", "images", "handoff", "ulw", "evidence"] as const;
const day = 86_400_000;

export interface SweepResult {
  removed: string[];
  failed: { path: string; error: string }[];
  /** Why nothing was looked at. */
  skipped?: string;
}

const plainDir = (path: string): boolean => {
  try {
    const info = lstatSync(path);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
};
const text = (file: string): string => {
  try {
    const info = lstatSync(file);
    return info.isFile() ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
};
const children = (dir: string): string[] => (plainDir(dir) ? readdirSync(dir).sort() : []);

/** The newest change at or below a path, links counted as themselves and never followed. */
function newest(path: string): number {
  const info = lstatSync(path);
  if (!info.isDirectory()) return info.mtimeMs;
  return Math.max(info.mtimeMs, ...readdirSync(path).map((name) => newest(join(path, name))));
}

/**
 * What can be removed one by one: each entry of a proof folder, and for an entry that holds nothing but folders
 * (`.numaru/ulw/review`, `.numaru/evidence/ulw`), each of those.
 */
function units(root: string): string[] {
  return children(root).flatMap((name) => {
    const path = join(root, name);
    if (!plainDir(path)) return [path];
    const inner = readdirSync(path).map((item) => join(path, item));
    return inner.length > 0 && inner.every(plainDir) ? inner : [path];
  });
}

/**
 * The texts of the work that runs or can be taken up again: ulw-loop runs that did not complete, ulw-execute plans
 * that are active or paused, graph runs that are not completed, and teams that are still there. A proof folder whose
 * path stands in one of them stays. The evidence of an open ulw-loop run is named by its folder.
 */
export function openWork(project: string, configRoot: string): { texts: string[]; folders: string[] } {
  const texts: string[] = [];
  const folders: string[] = [];
  const loops = join(project, ".numaru", "ulw-loop");
  for (const id of children(loops)) {
    const plan = text(join(loops, id, "goals.json"));
    let done = false;
    try {
      const parsed: unknown = JSON.parse(plan);
      done = isRecord(parsed) && typeof parsed.completedAt === "string" && parsed.completedAt !== "";
    } catch {
      // Unreadable: it may still be resumed.
    }
    if (done) continue;
    texts.push(plan);
    folders.push(join(project, ".numaru", "evidence", "ulw", id));
  }
  try {
    const works: unknown = JSON.parse(text(join(project, ".numaru", "ulw-execute", "works.json")) || "{}");
    for (const work of isRecord(works) && Array.isArray(works.works) ? works.works : [])
      if (isRecord(work) && (work.status === "active" || work.status === "paused")) {
        texts.push(JSON.stringify(work));
        if (typeof work.plan === "string") texts.push(text(join(project, work.plan)));
      }
  } catch {
    texts.push(text(join(project, ".numaru", "ulw-execute", "works.json")));
  }
  const graphs = join(configRoot, "graph");
  for (const session of children(graphs))
    for (const run of children(join(graphs, session))) {
      const record = text(join(graphs, session, run, "run.json"));
      if (!/"status"\s*:\s*"completed"/.test(record)) texts.push(record);
    }
  const teams = join(configRoot, "teams");
  for (const team of children(teams)) {
    const state = text(join(teams, team, "state.json"));
    if (state) texts.push(state, text(join(teams, team, "tasks.json")));
  }
  return { texts, folders };
}

/**
 * Removes the units of the proof folders of `project` in which nothing changed for `retentionDays`. `0` removes
 * nothing. The project folder is taken as it really is; a proof folder or a unit that is a link is left alone.
 */
export function sweepEvidence(
  project: string,
  options: { retentionDays: number; now: number; configRoot: string; home?: string },
): SweepResult {
  const result: SweepResult = { removed: [], failed: [] };
  if (options.retentionDays <= 0) return { ...result, skipped: "turned off" };
  let cwd: string;
  try {
    cwd = realpathSync(project);
  } catch {
    return { ...result, skipped: "the project folder cannot be read" };
  }
  const home = options.home ?? homedir();
  if (existsSync(home) && cwd === realpathSync(home)) return { ...result, skipped: "the session works in the home folder" };
  const base = join(cwd, ".numaru");
  if (!plainDir(base)) return { ...result, skipped: existsSync(base) ? ".numaru is not a plain folder" : "no .numaru folder" };
  if (existsSync(options.configRoot) && realpathSync(options.configRoot) === base) return { ...result, skipped: "the .numaru folder of the session is numaru's own" };
  const release = tryLock(join(base, "evidence-sweep.lock"));
  if (!release) return { ...result, skipped: "another session sweeps this project" };
  try {
    return sweepUnits(cwd, base, options, result);
  } finally {
    release();
  }
}

function sweepUnits(cwd: string, base: string, options: { retentionDays: number; now: number; configRoot: string }, result: SweepResult): SweepResult {
  const { texts, folders } = openWork(cwd, options.configRoot);
  const named = (path: string) => {
    const shown = relative(cwd, path).split(sep).join("/");
    return folders.some((folder) => path === folder || path.startsWith(`${folder}${sep}`) || folder.startsWith(`${path}${sep}`)) || texts.some((part) => part.includes(shown) || part.includes(path));
  };
  const limit = options.now - options.retentionDays * day;
  for (const folder of proofFolders) {
    const root = join(base, folder);
    if (!plainDir(root)) continue;
    for (const unit of units(root)) {
      const shown = relative(cwd, unit).split(sep).join("/");
      try {
        if (lstatSync(unit).isSymbolicLink() || newest(unit) >= limit || named(unit)) continue;
        // The way there may have changed since it was looked at.
        if (!plainDir(base) || !plainDir(root) || !plainDir(dirname(unit))) continue;
        rmSync(unit, { recursive: true, force: true });
        result.removed.push(shown);
      } catch (error) {
        result.failed.push({ path: shown, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return result;
}
