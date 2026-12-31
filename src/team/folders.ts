// The folders a team made for its members, and what may be taken away again. Another team can have moved into a parent
// folder that this one made, so nothing goes with its contents except a member's own folder.
import { lstatSync, rmdirSync, rmSync } from "node:fs";
import { dirname, resolve, toNamespacedPath } from "node:path";
import type { TeamMember } from "./types.ts";

type Placed = Pick<TeamMember, "worktreePath" | "worktreeCreated">;
export interface Cleared {
  /** Folders of members that the team made and that are still there. */
  kept: string[];
  failed: { path: string; error: unknown }[];
}

/** Codes by which the system says that this is no empty folder, or none that may be removed. */
const refusals = new Set(["ENOTEMPTY", "EEXIST", "ENOTDIR", "EPERM", "EACCES", "EBUSY", "EINVAL", "ELOOP"]);
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";

/** Removes a folder that holds nothing. False when it stays; one that is gone already counts as removed. */
export function removeEmptyFolder(path: string): boolean {
  try {
    rmdirSync(path);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return true;
    if (refusals.has(codeOf(error))) return false;
    throw error;
  }
}

/** Something else than a folder stands there now: a file or a link that somebody put in its place. */
function replaced(path: string): boolean {
  try {
    return !lstatSync(path).isDirectory();
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    if (codeOf(error) === "ENOTDIR") return true;
    throw error;
  }
}

/** From a member's folder up to the topmost one made with it. Empty when the one does not lie in the other. */
function chain(own: string, top: string): string[] {
  const last = toNamespacedPath(top);
  const found = [own];
  for (let at = own; toNamespacedPath(at) !== last; found.push(at)) {
    const above = dirname(at);
    if (above === at) return [];
    at = above;
  }
  return found;
}

/**
 * Takes away what a team made. A folder made for a member alone goes with all it holds. Where parents had to be made
 * too, only empty folders go, the parents after the folders of all members. Without a record nothing is touched.
 */
export function clearFolders(cwd: string, members: readonly Placed[]): Cleared {
  const result: Cleared = { kept: [], failed: [] };
  const parents = new Set<string>();
  const attempt = (path: string, work: () => void) => {
    try {
      work();
    } catch (error) {
      result.failed.push({ path, error });
    }
  };
  for (const { worktreePath, worktreeCreated } of members) {
    if (!worktreePath || !worktreeCreated) continue;
    const own = resolve(cwd, worktreePath);
    attempt(own, () => {
      const made = chain(own, resolve(cwd, worktreeCreated));
      if (made.length === 0 || made.some(replaced)) return void result.kept.push(own);
      if (made.length === 1) return rmSync(own, { recursive: true, force: true });
      if (!removeEmptyFolder(own)) return void result.kept.push(own);
      for (const parent of made.slice(1)) parents.add(parent);
    });
  }
  for (const parent of [...parents].sort((a, b) => b.length - a.length)) attempt(parent, () => void removeEmptyFolder(parent));
  return result;
}
