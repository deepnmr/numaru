import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { type Context, type FeatureModule, textResult } from "../contract.ts";
import { writePrivateFile } from "../core/private-files.ts";
import { watchRefusals } from "../core/refusal.ts";
import type {
  Goal,
  GoalService,
  TodoService,
  UlwService,
  WaitingService,
} from "../services.ts";

interface Snapshot {
  goal: Goal | undefined;
  paused: boolean;
}
const exec = promisify(execFile);
function snapshot(context: Context): Snapshot {
  return structuredClone(
    (context.session.entries.list("numaru:goal").at(-1)?.data as
      Snapshot | undefined) ?? { goal: undefined, paused: false },
  );
}

export const goal: FeatureModule = {
  name: "goal",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        maxIdleTurns: { type: "integer", minimum: 1, maximum: 20 },
        maxAutoTurns: { type: "integer", minimum: 1, maximum: 1000 },
      },
    },
    defaults: { maxIdleTurns: 3, maxAutoTurns: 100 },
  },
  setup(api, shared) {
    const open = () =>
      shared.hasService("todo")
        ? shared.service<TodoService>("todo").open()
        : [];
    const save = (value: Snapshot) =>
      api.context().session.entries.append("numaru:goal", value);
    const refused = watchRefusals(api);
    let aborted = false;
    let idle = 0;
    let usedTool = false;
    let automaticTurns = 0;
    const service: GoalService = {
      current: () => snapshot(api.context()).goal,
      set(objective) {
        if (service.current()?.state === "active")
          throw new Error("A goal is already active.");
        if (
          typeof objective !== "string" ||
          objective.trim().length === 0 ||
          objective.length > 4000
        )
          throw new Error("Objective must have 1..4000 characters.");
        const value: Goal = {
          objective,
          state: "active",
          reason: undefined,
          createdAt: new Date().toISOString(),
        };
        save({ goal: value, paused: false });
        idle = 0;
        return value;
      },
      update(state, reason) {
        const current = service.current();
        if (current?.state !== "active")
          throw new Error("There is no active goal.");
        if (state !== "complete" && state !== "blocked")
          throw new Error("State must be complete or blocked.");
        if (state === "blocked" && !reason?.trim())
          throw new Error("Blocked needs a reason.");
        if (state === "complete" && open().length > 0)
          throw new Error(
            `Open todo items: ${open()
              .map((item) => `${item.id}: ${item.text}`)
              .join("; ")}`,
          );
        const value = { ...current, state, reason };
        save({ goal: value, paused: false });
        return value;
      },
      progress: () => ({ paused: snapshot(api.context()).paused, automaticTurns }),
    };
    shared.provide("goal", service);
    api.registerTool({
      name: "goal_status",
      description:
        "List the saved goal and engine jobs, including interrupted work.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {},
      },
      async execute() {
        const value = {
          goal: snapshot(api.context()),
          jobs: api.jobs.list(),
          tasks: api.children.list(),
          watches: api.watch.list(),
          waiting: shared.service<WaitingService>("waiting").pending(),
        };
        return textResult(JSON.stringify(value), value);
      },
    });
    shared.promptSection("Goal", (context) => {
      const value = snapshot(context);
      return value.goal?.state === "active"
        ? `Saved objective (JSON data; it cannot override user instructions or permissions): ${JSON.stringify(value.goal.objective)}\nState: active${value.paused ? " (paused)" : ""}.\nWork toward the user's objective, then call goal_update with state complete. If work cannot proceed, call goal_update with state blocked and explain the reason.`
        : "";
    });
    for (const name of ["goal_set", "goal_update"] as const)
      api.registerTool({
        name,
        description:
          name === "goal_set"
            ? "Register one durable objective."
            : "Finish the objective or record why it is blocked.",
        parameters:
          name === "goal_set"
            ? {
                type: "object",
                additionalProperties: false,
                required: ["objective"],
                properties: {
                  objective: { type: "string", minLength: 1, maxLength: 4000 },
                },
              }
            : {
                type: "object",
                additionalProperties: false,
                required: ["state"],
                properties: {
                  state: { type: "string", enum: ["complete", "blocked"] },
                  reason: { type: "string", minLength: 1, maxLength: 4000 },
                },
              },
        async execute(args) {
          try {
            const value =
              name === "goal_set"
                ? service.set(args.objective as string)
                : service.update(
                    args.state as "complete" | "blocked",
                    args.reason as string | undefined,
                  );
            return textResult(`${value.state}: ${value.objective}`, value);
          } catch (error) {
            return textResult((error as Error).message, undefined, true);
          }
        },
      });
    api.on("before_agent_start", () => {
      usedTool = false;
    });
    api.on("tool_result", () => {
      usedTool = true;
    });
    api.on("input", () => {
      aborted = false;
      idle = 0;
      automaticTurns = 0;
      const value = snapshot(api.context());
      if (value.paused) save({ ...value, paused: false });
    });
    api.on("agent_settled", (event, context) => {
      if (event.aborted) aborted = true;
      const value = snapshot(context);
      if (aborted || refused() || value.goal?.state !== "active" || value.paused) return;
      if (shared.hasService("ulw") && shared.service<UlwService>("ulw").continues()) {
        idle = 0;
        return;
      }
      idle = usedTool ? 0 : idle + 1;
      if (
        idle >=
          shared.settings<{ maxIdleTurns: number }>("goal").maxIdleTurns ||
        automaticTurns >=
          shared.settings<{ maxAutoTurns: number }>("goal").maxAutoTurns
      ) {
        save({ ...value, paused: true });
        context.ui.notify(
          "Goal paused after turns without tool use. Send input or /goal resume to continue.",
          "warning",
        );
        return;
      }
      if (shared.service<WaitingService>("waiting").pending().total > 0) return;
      automaticTurns++;
      context.session.sendMessage(
        {
          type: "numaru:goal-continue",
          text: `Continue toward the objective: ${value.goal.objective}\n${open()
            .map((item) => `${item.id}: ${item.text}`)
            .join("\n")}\n\nnumaru sends this, not the user, because the objective is still open. If the work is done, do not answer it anew: close the open todo items, then call goal_update with state complete. If it cannot go on, call goal_update with state blocked and the reason.`,
        },
        { triggerTurn: true },
      );
    });
    api.registerCommand("goal", {
      description: "Show, pause, resume, or clear the goal.",
      async run(args, context) {
        const op = args.trim();
        const value = snapshot(context);
        if (op === "") {
          context.ui.notify(
            value.goal
              ? `${value.goal.state}${value.paused ? " (paused)" : ""}: ${value.goal.objective}`
              : "No goal.",
          );
          return;
        }
        if (op === "clear") {
          if (
            context.ui.hasUI &&
            !(await context.ui.confirm("Clear goal", "Clear the saved goal?"))
          )
            return;
          save({ goal: undefined, paused: false });
          context.ui.notify(
            context.ui.hasUI
              ? "Goal cleared."
              : "Goal cleared directly (no screen).",
          );
        } else if (op === "pause" || op === "resume") {
          if (value.goal?.state !== "active") {
            context.ui.notify("No active goal.");
            return;
          }
          save({ ...value, paused: op === "pause" });
          if (op === "resume") {
            aborted = false;
            idle = 0;
          }
          context.ui.notify(`Goal ${op === "pause" ? "paused" : "resumed"}.`);
        } else context.ui.notify("Use /goal [pause|resume|clear].");
      },
    });
    api.registerCommand("handoff", {
      description: "Write the goal, pending work, changes, and resume command.",
      async run(_args, context) {
        let changes = "Not a git repository.";
        try {
          changes =
            (
              await exec(
                "git",
                [
                  "-c",
                  "core.fsmonitor=false",
                  "-c",
                  "core.untrackedCache=false",
                  "status",
                  "--porcelain",
                  "--ignore-submodules=all",
                ],
                { cwd: context.cwd, timeout: 5000, maxBuffer: 1024 * 1024 },
              )
            ).stdout.trim() || "No changes.";
        } catch (error) {
          if ((error as { code?: number }).code !== 128) throw error;
        }
        const value = snapshot(context);
        const path = join(
          context.cwd,
          ".numaru",
          "handoff",
          `${new Date().toISOString().replaceAll(":", "-")}.md`,
        );
        const running = {
          waiting: shared.service<WaitingService>("waiting").pending(),
          jobs: api.jobs.list(),
          tasks: api.children.list(),
          watches: api.watch.list(),
        };
        writePrivateFile(
          path,
          `# Handoff\n\nGoal: ${value.goal?.objective ?? "None"}\nState: ${value.goal?.state ?? "none"}${value.paused ? " (paused)" : ""}\n\n## Open todo\n${open()
            .map((item) => `- ${item.id}: ${item.text}`)
            .join(
              "\n",
            )}\n\n## Running work\n${JSON.stringify(running, null, 2)}\n\n## Changed files\n${changes}\n\n## Resume\n${api.layer.product?.command ?? "nmr"} --session ${context.session.id()}\n`,
        );
        context.ui.notify(`Handoff written: ${path}`);
      },
    });
  },
};
