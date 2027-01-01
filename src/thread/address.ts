// Finds the session somebody means: by its id, by its exact name, or for a handoff by a name that is only close.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { fail, type Failure } from "./errors.ts";

export interface Place {
  thread_id: string;
  name: string | null;
  /** Shown for a session without a name. */
  title: string | null;
  cwd: string;
  updated_at: string | null;
  status: "live" | "resumable";
  /** Where its conversation is saved. */
  file?: string | null;
}
export interface Scope {
  cwd: string;
  all: boolean;
}
const mostCandidates = 10;
const mostScanned = 500;
const acceptScore = 0.72;
const acceptLead = 0.08;
const weights = { name: 1, title: 0.85, folder: 0.7 };

export const normalName = (value: string): string => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

const real = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
/** A `.git` folder, or the `.git` file of a linked worktree. One whose folder is gone, as a pruned worktree leaves it, is dead. */
function gitEntry(dir: string): "live" | "dead" | undefined {
  const entry = join(dir, ".git");
  try {
    if (statSync(entry).isDirectory()) return "live";
    const target = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(entry, "utf8"))?.[1];
    return target !== undefined && existsSync(resolvePath(dir, target)) ? "live" : "dead";
  } catch {
    return existsSync(entry) ? "dead" : undefined;
  }
}
function checkoutOf(cwd: string): string {
  const start = real(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    const entry = gitEntry(dir);
    if (entry === "live") return dir;
    // git stops there too and knows no checkout for anything below.
    if (entry === "dead" || dirname(dir) === dir) return start;
  }
}
// A list of sessions asks this for every folder they work in.
const rootLifeMs = 60_000;
const mostRoots = 1024;
const roots = new Map<string, { root: string; at: number }>();
/** The checkout a folder belongs to, or the folder itself. Every linked worktree counts as a workspace of its own. */
export function workspaceOf(cwd: string): string {
  const now = Date.now();
  const known = roots.get(cwd);
  roots.delete(cwd);
  if (!existsSync(cwd)) return checkoutOf(cwd);
  if (known && now - known.at < rootLifeMs) {
    roots.set(cwd, known);
    return known.root;
  }
  const root = checkoutOf(cwd);
  roots.set(cwd, { root, at: now });
  if (roots.size > mostRoots) roots.delete(roots.keys().next().value!);
  return root;
}
/** What a folder works on, as a message names it: the repository of its origin remote, else the name of its checkout. */
export function projectOf(cwd: string): string {
  const root = workspaceOf(cwd);
  let config: string | undefined;
  try {
    const entry = join(root, ".git");
    let dir = entry;
    if (!statSync(entry).isDirectory()) dir = resolvePath(root, /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(entry, "utf8"))![1]!);
    // A linked worktree keeps its remotes in the repository it belongs to.
    if (existsSync(join(dir, "commondir"))) dir = resolvePath(dir, readFileSync(join(dir, "commondir"), "utf8").trim());
    config = readFileSync(join(dir, "config"), "utf8");
  } catch {
    // Not a checkout, or one that cannot be read: the folder names it.
  }
  const remote = /^\[remote "origin"\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(config ?? "")?.[1];
  const url = /^\s*url\s*=\s*(.+?)\s*$/m.exec(remote ?? "")?.[1];
  const fromUrl = url?.replace(/[/\\]+$/, "").split(/[/\\:]/).at(-1)?.replace(/\.git$/, "");
  return fromUrl || basename(root) || "root";
}
/** The spellings under which the engine may have filed sessions of this workspace. */
export const workspaceFolders = (cwd: string): string[] => [...new Set([cwd, real(cwd), workspaceOf(cwd)])];

export function inScope<T extends Pick<Place, "cwd">>(places: readonly T[], scope: Scope): T[] {
  if (scope.all) return [...places];
  const home = workspaceOf(scope.cwd);
  const known = new Map<string, boolean>();
  return places.filter(({ cwd }) => {
    if (!known.has(cwd)) known.set(cwd, workspaceOf(cwd) === home);
    return known.get(cwd);
  });
}

const candidates = (places: readonly Place[]) => ({
  candidates: places
    .toSorted((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? "") || a.thread_id.localeCompare(b.thread_id))
    .slice(0, mostCandidates)
    .map(({ thread_id, name, title, cwd, updated_at, status }) => ({ thread_id, name: name ?? title, cwd, updated_at, status })),
});
function unusable(address: string): Failure | undefined {
  // oxlint-disable-next-line no-control-regex
  if (normalName(address) === "" || /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/.test(address)) return fail("invalid_arguments", "The address of the session is empty or holds control characters.");
}

export function resolve<T extends Place>(places: readonly T[], address: string, scope: Scope): { kind: "ok"; place: T } | Failure {
  const bad = unusable(address);
  if (bad) return bad;
  // An id names one session, so a hit elsewhere is never answered with "not found".
  const byId = places.filter((place) => place.thread_id === address);
  if (byId.length > 0 && inScope(byId, scope).length === 0) return fail("scope_denied", `Session ${address} works in another workspace.`);
  if (byId.length === 1) return { kind: "ok", place: byId[0]! };
  // Copies of one conversation can have gone different ways. Which one counts is not for us to guess.
  if (byId.length > 1)
    return fail(
      "ambiguous_target",
      `Session ${address} is saved in ${byId.length} files.`,
      { ...candidates(byId), files: byId.flatMap(({ file }) => file ?? []) },
      "Give the path of the file you mean instead of the thread_id.",
    );
  const named = inScope(places.filter((place) => normalName(place.name ?? "") === normalName(address)), scope);
  if (named.length === 1) return { kind: "ok", place: named[0]! };
  if (named.length > 1) return fail("ambiguous_target", `${named.length} sessions are called "${address}".`, candidates(named), "Use the thread_id of the one you mean.");
  return fail("not_found", `No session ${scope.all ? "" : "of this workspace "}has the id or name "${address}".`);
}

/** Eight or more characters of an id, as somebody copies them from a list. */
export const isIdStart = (address: string): boolean => /^[0-9a-f]{8}[0-9a-f-]{0,28}$/.test(address);
/** The only session whose id begins like this. Asked last: a name that looks like an id is still a name. */
export function byStart<T extends Place>(places: readonly T[], start: string, scope: Scope): { kind: "ok"; place: T } | Failure {
  const all = places.filter((place) => place.thread_id.startsWith(start));
  const near = inScope(all, scope);
  if (near.length === 1) return { kind: "ok", place: near[0]! };
  if (near.length > 1) return fail("ambiguous_target", `The ids of ${near.length} sessions begin with ${start}.`, candidates(near), "Use the whole thread_id of the one you mean.");
  if (all.length > 0) return fail("scope_denied", `The session whose id begins with ${start} works in another workspace.`);
  return fail("not_found", `No session has the id or name "${start}", or an id that begins like that.`);
}

/** Share of three-letter pieces two texts have in common, from 0 to 1. */
function likeness(a: string, b: string): number {
  const pieces = (value: string) => Array.from({ length: Math.max(0, value.length - 2) }, (_, at) => value.slice(at, at + 3));
  const left = pieces(a);
  const right = pieces(b);
  if (left.length === 0 || right.length === 0) return 0;
  const rest = [...right];
  let common = 0;
  for (const piece of left) {
    const at = rest.indexOf(piece);
    if (at < 0) continue;
    rest.splice(at, 1);
    common++;
  }
  return (2 * common) / (left.length + right.length);
}
/** The session whose name is clearly the closest. A folder name alone never decides. */
export function closest<T extends Place>(places: readonly T[], address: string): { kind: "ok"; place: T } | Failure {
  const wanted = normalName(address);
  if (unusable(address) || wanted.length < 3) return fail("invalid_arguments", "Give at least three letters of the name.");
  if (places.length > mostScanned) return fail("ambiguous_target", `${places.length} sessions are too many to guess among.`, undefined, "Use a thread_id from thread_list.");
  const scored = places
    .map((place) => ({
      place,
      score: Math.max(
        weights.name * likeness(wanted, normalName(place.name ?? "")),
        weights.title * likeness(wanted, normalName(place.title ?? "")),
        weights.folder * likeness(wanted, normalName(basename(place.cwd))),
      ),
    }))
    .sort((a, b) => b.score - a.score || a.place.thread_id.localeCompare(b.place.thread_id));
  const [first, second] = scored;
  if (!first || first.score < acceptScore) return fail("not_found", `No session is called anything close to "${address}".`);
  if (first.score - (second?.score ?? 0) < acceptLead) return fail("ambiguous_target", `Several sessions are about as close to "${address}".`, candidates(scored.slice(0, mostCandidates).map(({ place }) => place)), "Use the thread_id of the one you mean.");
  return { kind: "ok", place: first.place };
}
