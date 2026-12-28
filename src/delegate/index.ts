import { randomUUID } from "node:crypto";
import type {
  Api,
  Child,
  ChildResult,
  FeatureModule,
  Job,
  ModelRef,
  Shared,
} from "../contract.ts";
import { textResult } from "../contract.ts";
import { yolo } from "../core/yolo.ts";
import { trustedWorkspace } from "../shared.ts";
import { realpathSync } from "node:fs";
import type {
  DelegateService,
  ModelsService,
  SkillsService,
  TaskOutcome,
  TaskRequest,
  WaitingService,
} from "../services.ts";
import { fallback } from "../models/fallback.ts";
import { discoverAgents, readOnlyTools, renderDelegation } from "./agents.ts";
import {
  createWorktree,
  mergeWorktree,
  removeWorktree,
  restoreWorktree,
} from "./worktree.ts";

interface Request extends TaskRequest {
  name?: string;
  key?: string;
  skills?: string[];
}
interface Settings {
  maxConcurrent: number;
  perProvider: Record<string, number>;
  maxQueued: number;
  timeoutMinutes: number;
  categoryInstructions: Record<string, string>;
}
interface RecordState extends Omit<TaskOutcome, "state"> {
  state: TaskOutcome["state"] | "queued" | "running";
  name?: string | undefined;
  key?: string | undefined;
}
interface Task {
  record: RecordState;
  request: Request;
  controller: AbortController;
  promise: Promise<TaskOutcome>;
  resolve(value: TaskOutcome): void;
  child?: Child;
  job?: Job;
  background: boolean;
  readOnly?: boolean;
}

const string = { type: "string", minLength: 1, maxLength: 10000 };
const selector = { id: string, name: string };
const requestSchema = {
  type: "object",
  additionalProperties: false,
  required: ["prompt"],
  properties: {
    prompt: { ...string, maxLength: 100000 },
    agent: string,
    category: string,
    title: string,
    name: string,
    key: string,
    isolated: { type: "boolean" },
    skills: { type: "array", maxItems: 32, items: string },
  },
};

export function setupDelegate(api: Api, shared: Shared): void {
  api.registerFlag("approve-task-merge", {
    type: "boolean",
    default: false,
    description:
      "Authorize task merges for this process, including headless sessions.",
  });
  const tasks = new Map<string, Task>();
  const settings = () => shared.settings<Settings>("delegate");
  const saved = (): RecordState[] =>
    api
      .context()
      .session.entries.list("numaru:task")
      .map((entry) => entry.data as RecordState);
  const agents = () => {
    const cwd = realpathSync(api.context().session.cwd());
    return discoverAgents(
      api.layer.dir,
      shared.agentDir(),
      cwd,
      trustedWorkspace(api, cwd) ? [cwd] : [],
    );
  };
  const persist = (record: RecordState) =>
    api.context().session.entries.append("numaru:task", {
      ...record,
      text: record.text.slice(0, 20000),
    });
  const live = (task: Task) =>
    task.record.state === "queued" || task.record.state === "running";
  const lookup = (value: string): Task | undefined =>
    tasks.get(value) ??
    [...tasks.values()].reverse().find((task) => task.record.name === value);
  const read = (value: string): RecordState | undefined => {
    const task = lookup(value);
    if (task)
      return {
        ...task.record,
        text: live(task)
          ? (task.child?.output() ?? task.record.text)
          : task.record.text,
      };
    return saved()
      .reverse()
      .find((record) => record.id === value || record.name === value);
  };
  let running = 0;
  const active = new Set<Task>();
  const providers = new Map<string, number>();
  const queue: {
    provider: string;
    task: Task;
    resolve(release: () => void): void;
  }[] = [];
  const pump = () => {
    const config = settings();
    for (let index = 0; index < queue.length;) {
      const next = queue[index];
      if (!next) break;
      if (next.task.controller.signal.aborted) {
        queue.splice(index, 1);
        next.resolve(() => {});
        continue;
      }
      if (running >= Math.min(config.maxConcurrent, api.children.limit()))
        break;
      if ([...active].some((task) => task.readOnly !== next.task.readOnly)) {
        index++;
        continue;
      }
      const count = providers.get(next.provider) ?? 0;
      if (count >= (config.perProvider[next.provider] ?? 32)) {
        index++;
        continue;
      }
      queue.splice(index, 1);
      running++;
      active.add(next.task);
      next.task.record.state = "running";
      providers.set(next.provider, count + 1);
      api.emit("delegate_running", {
        id: next.task.record.id,
        running,
        provider: next.provider,
        at: Date.now(),
      });
      next.resolve(() => {
        running--;
        active.delete(next.task);
        providers.set(next.provider, (providers.get(next.provider) ?? 1) - 1);
        api.emit("delegate_running", {
          id: next.task.record.id,
          running,
          provider: next.provider,
          at: Date.now(),
        });
        pump();
      });
    }
  };
  const acquire = (task: Task, model: ModelRef | undefined) =>
    new Promise<() => void>((resolve) => {
      queue.push({
        task,
        provider:
          model?.provider ??
          api.context().session.model.current()?.provider ??
          "",
        resolve,
      });
      pump();
    });
  const finish = (task: Task, outcome: TaskOutcome) => {
    if (!live(task)) return;
    Object.assign(task.record, outcome);
    persist(task.record);
    task.resolve({ ...outcome });
    pump();
  };
  const cancel = (id: string, note?: string): boolean => {
    const task = lookup(id);
    if (!task) return false;
    if (!live(task)) {
      return false;
    }
    task.job?.cancel();
    task.controller.abort();
    task.child?.cancel();
    finish(task, {
      ...task.record,
      state: "cancelled",
      text: task.child?.output() ?? "",
      error: note,
    });
    if (task.record.worktree && note === undefined) {
      const worktree = task.record.worktree;
      const cleanup = () => {
        try {
          removeWorktree(api.context().session.cwd(), worktree);
          task.record.worktree = undefined;
          persist(task.record);
        } catch (error) {
          api.emit("delegate_cleanup_failed", {
            id: task.record.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      };
      if (task.child) void task.child.result().then(cleanup);
      else cleanup();
    }
    pump();
    return true;
  };
  const execute = async (task: Task) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = task.request;
      const found = agents();
      const agent = found.agents.find(
        (candidate) => candidate.name === (request.agent ?? "worker"),
      );
      if (!agent) {
        const wanted = request.agent ?? "worker";
        // A definition file with that name may exist but was left out for a format problem: say so.
        const skipped = found.problems.filter((problem) =>
          problem.path.endsWith(`/${wanted}.md`),
        );
        const hint =
          skipped.length === 0
            ? `Known agents: ${found.agents.map((candidate) => candidate.name).join(", ")}.`
            : skipped
                .map(
                  (problem) =>
                    `${problem.path} was not loaded: ${problem.message}`,
                )
                .join("; ");
        throw new Error(`Unknown agent: ${wanted}. ${hint}`);
      }
      const category = request.category ?? agent.category ?? "default";
      task.readOnly = agent.readOnly;
      const routing = shared.hasService("models")
        ? shared.service<ModelsService>("models")
        : undefined;
      const instructions = [
        agent.instructions,
        settings().categoryInstructions[category] ?? "",
      ];
      for (const skill of request.skills ?? []) {
        const body = shared.hasService("skills")
          ? shared
              .service<SkillsService>("skills")
              .body(skill, api.context().session.cwd())
          : undefined;
        if (body === undefined)
          throw new Error(
            `Unknown skill: ${skill}${shared.hasService("skills") ? "" : " (skills feature is unavailable)"}`,
          );
        instructions.push(body);
      }
      if (request.isolated)
        task.record.worktree = createWorktree(
          api.context().session.cwd(),
          shared.configRoot(),
          task.record.id,
        );
      const minutes = settings().timeoutMinutes;
      if (minutes > 0)
        timer = setTimeout(
          () =>
            cancel(
              task.record.id,
              "Task timeout: the configured time limit was exceeded.",
            ),
          minutes * 60000,
        );
      const result = await fallback(
        routing?.chain(category) ?? [],
        api.context().session.model.list(),
        async (model): Promise<Omit<ChildResult, "id">> => {
          const release = await acquire(task, model);
          try {
            if (task.controller.signal.aborted)
              return {
                state: "cancelled",
                text: "",
                error: task.record.error,
                model,
              };
            task.record.state = "running";
            persist(task.record);
            const tools = agent.tools.filter(
              (tool) =>
                !tool.startsWith("task") &&
                ![
                  "read",
                  "write",
                  "edit",
                  "bash",
                  "grep",
                  "find",
                  "ls",
                ].includes(tool) &&
                (!agent.readOnly || !["write", "edit", "bash"].includes(tool)),
            );
            task.child = api.children.spawn({
              prompt: request.prompt,
              title: task.record.title,
              instructions: instructions.filter(Boolean).join("\n\n"),
              tools,
              ...(model ? { model } : {}),
              cwd: task.record.worktree?.path ?? api.context().session.cwd(),
            });
            return await task.child.result();
          } finally {
            release();
          }
        },
        routing?.strict() ?? false,
      );
      finish(task, { ...task.record, ...result });
    } catch (error) {
      finish(task, {
        ...task.record,
        state: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const enqueue = (request: Request, background: boolean): Task => {
    const deferred = Promise.withResolvers<TaskOutcome>();
    const record: RecordState = {
      id: randomUUID(),
      name: request.name,
      key: request.key,
      title: request.title ?? request.prompt.slice(0, 100),
      state: "queued",
      text: "",
      error: undefined,
      requested: undefined,
      answered: undefined,
      fallback: false,
      attempts: [],
      worktree: undefined,
    };
    const task: Task = {
      record,
      request,
      controller: new AbortController(),
      promise: deferred.promise,
      resolve: deferred.resolve,
      background,
    };
    const active = [...tasks.values()].filter(live);
    tasks.set(record.id, task);
    persist(record);
    if (
      active.length >= settings().maxQueued ||
      (request.name !== undefined &&
        active.some((entry) => entry.record.name === request.name))
    ) {
      finish(task, {
        ...record,
        state: "failed",
        error:
          active.length >= settings().maxQueued
            ? "Task queue limit exceeded."
            : `Live task name already exists: ${request.name}`,
      });
    } else {
      if (background)
        task.job = api.jobs.start({
          title: record.title,
          run: async () => JSON.stringify(await task.promise),
        });
      void execute(task);
    }
    return task;
  };
  const service: DelegateService & {
    problems(): { path: string; message: string }[];
  } = {
    run: async (requests, signal) => {
      const batch = requests.map((request) => enqueue(request, false));
      const abort = () => {
        for (const task of batch) cancel(task.record.id);
      };
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
      try {
        return await Promise.all(batch.map((task) => task.promise));
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    },
    start: (request) => enqueue(request, true).record.id,
    status: (id) => read(id),
    cancel,
    send: (id, text) => {
      const task = lookup(id);
      if (!task || !live(task) || !task.child) return false;
      task.child.steer(text);
      return true;
    },
    pending: () =>
      [...tasks.values()].filter((task) => task.background && live(task))
        .length,
    problems: () => agents().problems,
  };
  shared.provide("delegate", service);
  api.on("tool_call", (event) => {
    if (
      readOnlyTools.has(event.toolName) ||
      ["task", "task_cancel", "task_send"].includes(event.toolName)
    )
      return;
    if ([...active].some((task) => task.readOnly))
      return {
        block: true,
        reason:
          "A read-only helper is running. Wait for it to finish or cancel it with task_cancel before changing files or running commands.",
      };
  });
  shared
    .service<WaitingService>("waiting")
    .register("delegate", service.pending);
  shared.promptSection("Delegation", () =>
    renderDelegation(
      agents().agents,
      shared.hasService("models")
        ? shared.service<ModelsService>("models").categories()
        : ["default"],
    ),
  );
  api.on("session_start", (event) => {
    if (event.reason !== "resume") return;
    const latest = new Map(saved().map((record) => [record.id, record]));
    for (const record of latest.values())
      if (record.state === "queued" || record.state === "running")
        persist({
          ...record,
          state: "interrupted",
          error: "Task interrupted when its process ended.",
        });
  });
  api.on("session_shutdown", () => {
    for (const task of tasks.values()) if (live(task)) cancel(task.record.id);
  });
  api.registerTool({
    name: "task",
    description:
      "Delegate independent tasks; results follow request order. Read-only helpers run together; workers wait until they finish, and parent write/edit/bash calls are blocked until you wait or cancel the helpers with task_cancel.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["tasks"],
      properties: {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 16,
          items: requestSchema,
        },
        background: { type: "boolean" },
      },
    },
    execute: async (args, context) => {
      const requests = args.tasks as Request[];
      if (args.background === true) {
        const ids = requests.map((request) => service.start(request));
        return textResult(JSON.stringify({ ids }), { ids });
      }
      const outcomes = await service.run(requests, context.signal);
      return textResult(
        JSON.stringify(outcomes),
        outcomes,
        outcomes.every((outcome) => outcome.state === "failed"),
      );
    },
  });
  for (const name of ["task_output", "task_cancel", "task_send", "task_merge"])
    api.registerTool({
      name,
      description: `${name.replaceAll("_", " ")} by id or name.`,
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          ...selector,
          ...(name === "task_send" ? { text: string } : {}),
          ...(name === "task_merge"
            ? { mode: { type: "string", enum: ["patch", "branch"] } }
            : {}),
        },
        required:
          name === "task_send"
            ? ["text"]
            : name === "task_merge"
              ? ["mode"]
              : [],
      },
      execute: async (args, context) => {
        if ((typeof args.id === "string") === (typeof args.name === "string"))
          return textResult(
            "Provide exactly one of id or name.",
            undefined,
            true,
          );
        const id = String(args.id ?? args.name);
        const record = read(id);
        if (!record) return textResult(`Unknown task: ${id}`, undefined, true);
        try {
          if (name === "task_output")
            return textResult(JSON.stringify(record), record);
          if (name === "task_cancel")
            return cancel(id)
              ? textResult("Task cancelled.", read(id))
              : textResult("Task is already finished.", record, true);
          if (name === "task_send")
            return service.send(id, String(args.text))
              ? textResult("Instruction sent.")
              : textResult("Task is not running.", undefined, true);
          if (
            !record.worktree ||
            record.state === "queued" ||
            record.state === "running"
          )
            return textResult(
              "Task has no finished worktree to merge.",
              undefined,
              true,
            );
          restoreWorktree(
            context.cwd,
            shared.configRoot(),
            record.id,
            record.worktree,
          );
          if (
            !yolo(api) &&
            api.getFlag("approve-task-merge") !== true &&
            !(
              context.ui.hasUI &&
              (await context.ui.confirm(
                "Merge task changes?",
                `Task ${record.id}; ${args.mode} merge from ${record.worktree.path}`,
              ))
            )
          )
            return textResult(
              "Merging task changes requires confirmation.",
              undefined,
              true,
            );
          const result = mergeWorktree(
            api.context().session.cwd(),
            record.worktree,
            args.mode as "patch" | "branch",
          );
          record.worktree = undefined;
          const task = lookup(id);
          if (task) task.record.worktree = undefined;
          persist(record);
          return textResult(result);
        } catch (error) {
          return textResult(
            error instanceof Error ? error.message : String(error),
            undefined,
            true,
          );
        }
      },
    });
}

export const delegate: FeatureModule = {
  name: "delegate",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        maxConcurrent: { type: "integer", minimum: 1, maximum: 32 },
        perProvider: {
          type: "object",
          additionalProperties: { type: "integer", minimum: 1, maximum: 32 },
        },
        maxQueued: { type: "integer", minimum: 1, maximum: 10000 },
        timeoutMinutes: { type: "number", minimum: 0, maximum: 10080 },
        categoryInstructions: {
          type: "object",
          additionalProperties: { type: "string", maxLength: 100000 },
        },
      },
    },
    defaults: {
      maxConcurrent: 4,
      perProvider: {},
      maxQueued: 64,
      timeoutMinutes: 30,
      categoryInstructions: {},
    },
  },
  setup: setupDelegate,
};
