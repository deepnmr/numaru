// Files of the teams: `<config>/teams/<run>/` holds state.json, tasks.json and one mailbox folder per receiver.
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { TeamError, type TeamState, type TeamTask, type TeamTaskStatus } from "./types.ts";

const lock = { waitMs: 15_000, staleMs: 300_000 };
const retentionMs = 7 * 24 * 60 * 60 * 1000;
const runId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function createTeamStore(root: string) {
  const dir = (id: string) => {
    if (!runId.test(id)) throw new TeamError("TEAM_UNKNOWN", `"${id}" is no team run id.`);
    return join(root, id);
  };
  const stateFile = (id: string) => join(dir(id), "state.json");
  const load = (id: string): TeamState | undefined => {
    const value = readJsonFile(stateFile(id));
    return isRecord(value) && Array.isArray(value.members) ? (value as unknown as TeamState) : undefined;
  };
  const save = (state: TeamState) => writePrivateFile(stateFile(state.id), `${JSON.stringify(state, null, 2)}\n`);
  return {
    dir,
    load,
    create(state: TeamState) {
      ensurePrivateDir(dir(state.id));
      save(state);
    },
    /** Changes the state while no other process can. Throws when the team is gone. */
    change(id: string, edit: (state: TeamState) => void): Promise<TeamState> {
      if (!existsSync(stateFile(id))) throw new TeamError("TEAM_UNKNOWN", `There is no team ${id}.`);
      return withLock(
        join(dir(id), ".lock"),
        () => {
          const state = load(id);
          if (!state) throw new TeamError("TEAM_UNKNOWN", `There is no team ${id}.`);
          edit(state);
          save(state);
          return state;
        },
        lock,
      );
    },
    remove: (id: string) => rmSync(dir(id), { recursive: true, force: true }),
    /** Every readable team; what was left behind for a week is cleared away. */
    list(): TeamState[] {
      if (!existsSync(root)) return [];
      return readdirSync(root).flatMap((id) => {
        if (!runId.test(id)) return [];
        try {
          const state = load(id);
          if (Date.now() - statSync(join(root, id)).mtimeMs > retentionMs && (!state || Date.now() - statSync(stateFile(id)).mtimeMs > retentionMs)) {
            rmSync(join(root, id), { recursive: true, force: true });
            return [];
          }
          return state ? [state] : [];
        } catch {
          return [];
        }
      });
    },
  };
}
export type TeamStore = ReturnType<typeof createTeamStore>;

const steps: Record<TeamTaskStatus, readonly TeamTaskStatus[]> = {
  pending: ["claimed", "deleted"],
  claimed: ["in_progress", "deleted"],
  in_progress: ["completed", "deleted"],
  completed: ["deleted"],
  deleted: [],
};

/** The shared list of work of one team. Every change goes through one lock, so a task has one owner. */
export function createTaskList(dir: string) {
  const file = join(dir, "tasks.json");
  const load = (): { last: number; tasks: TeamTask[] } => {
    const value = readJsonFile(file);
    return isRecord(value) && Array.isArray(value.tasks) ? (value as unknown as { last: number; tasks: TeamTask[] }) : { last: 0, tasks: [] };
  };
  const change = <T>(edit: (list: { last: number; tasks: TeamTask[] }) => T) =>
    withLock(
      join(dir, ".tasks.lock"),
      () => {
        const list = load();
        const result = edit(list);
        writePrivateFile(file, `${JSON.stringify(list, null, 2)}\n`);
        return result;
      },
      lock,
    );
  const pick = (tasks: readonly TeamTask[], id: string): TeamTask => {
    const task = tasks.find((item) => item.id === id);
    if (!task) throw new TeamError("TASK_UNKNOWN", `The team has no task ${id}.`);
    return task;
  };
  function claim(tasks: readonly TeamTask[], task: TeamTask, owner: string): void {
    if (task.status !== "pending") throw new TeamError("ALREADY_CLAIMED", `Task ${task.id} is ${task.status}${task.owner ? ` and belongs to ${task.owner}` : ""}.`);
    // A blocker that no longer exists blocks nothing.
    const open = task.blockedBy.filter((id) => tasks.some((item) => item.id === id && item.status !== "completed"));
    if (open.length > 0) throw new TeamError("BLOCKED_BY", `Task ${task.id} waits for ${open.join(", ")}.`);
    const now = Date.now();
    Object.assign(task, { status: "claimed", owner, claimedAt: now, updatedAt: now });
  }
  return {
    list: (filter: { status?: string; owner?: string } = {}) =>
      load().tasks.filter((task) => (filter.status === undefined || task.status === filter.status) && (filter.owner === undefined || task.owner === filter.owner)),
    get: (id: string) => pick(load().tasks, id),
    create: (input: { subject: string; description: string; blockedBy: string[] }) =>
      change((list) => {
        const now = Date.now();
        const task: TeamTask = { id: String(++list.last), status: "pending", ...input, createdAt: now, updatedAt: now };
        list.tasks.push(task);
        return task;
      }),
    update: (id: string, status: TeamTaskStatus, owner: string) =>
      change(({ tasks }) => {
        const task = pick(tasks, id);
        if (status === "claimed") {
          claim(tasks, task, owner);
          return task;
        }
        if (task.status === status) return task;
        // Starting a task nobody holds takes it first.
        if (task.status === "pending" && status === "in_progress") claim(tasks, task, owner);
        if (!steps[task.status].includes(status)) throw new TeamError("INVALID_TRANSITION", `Task ${id} is ${task.status}; it cannot become ${status}.`);
        if (status !== "deleted" && task.owner !== owner) throw new TeamError("CROSS_OWNER", `Task ${id} belongs to ${task.owner}, not to ${owner}.`);
        Object.assign(task, { status, updatedAt: Date.now() });
        return task;
      }),
  };
}
