// Ultrawork: arms on a request in plain words, keeps the state of loop runs and plans, and carries both on by itself.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Context, FeatureModule, ModelRef, Session } from "../contract.ts";
import { textResult } from "../contract.ts";
import { withCallSignal } from "../core/call-signal.ts";
import { kibitzerRole } from "../core/launch.ts";
import { isRecord, readPrivateText } from "../core/private-files.ts";
import { refused } from "../core/refusal.ts";
import type { GoalService, SkillsService, TodoService, UlwService, WaitingService } from "../services.ts";
import { brings, type Named, readRequest } from "./keywords.ts";
import { createLoop, loopOps, runnable } from "./loop.ts";
import { UlwError } from "./store.ts";
import { createWorks } from "./work.ts";

const entryType = "ulw-armed";
const continuationLimit = 8;
/** Tools that only look at the run or change its recorded state. A change shows in the state itself, so they are no work. */
const stateTools = new Set(["ulw_loop", "ulw_work"]);
const stopNotice = "Ultrawork stopped with work left in the plan: the last turn did nothing and the state of the plan is as it was. Send a message to go on.";
// Every frame is equally wide, so nothing to the right of it moves.
const frames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const frameMs = 90;

const reminder =
  "<numaru-ultrawork-reminder>Ultrawork is already on in this session. The ultrawork rules above still apply: read them again and go on.</numaru-ultrawork-reminder>";
const fanOut = `<numaru-todo-reminder>
Ultrawork is on and this list has just been started. Before the first item:
1. Weigh the items: how many, how large, which touch the same files.
2. Decide whether helpers pay off. Parts that are independent and write to different files can run side by side; small or entangled parts are faster done here.
3. Tell the user the decision and its reason, whichever way it goes, with the category of each part you hand out.
4. Keep the list true: start and finish items the moment it happens, add what you discover, drop what is obsolete.
</numaru-todo-reminder>`;

/** Whether the run that just ended is a finished answer. A failed, refused, cut or aborted one is not carried on. */
export function finished(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  const last = messages.findLastIndex((message) => isRecord(message) && message.role === "assistant");
  const answer: unknown = messages[last];
  if (!isRecord(answer) || refused(answer)) return false;
  const calls = Array.isArray(answer.content) && answer.content.some((part) => isRecord(part) && part.type === "toolCall");
  if (answer.stopReason !== "stop" && answer.stopReason !== "length" && !(answer.stopReason === "toolUse" && !calls)) return false;
  return !messages.slice(last + 1).some(
    (message) =>
      isRecord(message) &&
      message.role === "toolResult" &&
      message.isError === true &&
      /\babort(?:ed)?\b/i.test(JSON.stringify(message.content ?? "")),
  );
}

const text = { type: "string", minLength: 1, maxLength: 20000 };
const criterion = {
  type: "object",
  additionalProperties: false,
  required: ["scenario", "expectedEvidence"],
  properties: {
    scenario: text,
    expectedEvidence: text,
    userModel: { type: "string", enum: ["happy", "edge", "regression", "adversarial"] },
    essential: { type: "boolean" },
  },
};
const criteria = { type: "array", minItems: 1, maxItems: 30, items: criterion };

/**
 * Which text of the ultrawork rules a model gets. GPT models and DeepSeek V4.1 Flash, which runs a core taken from
 * GPT 6.2, follow their own system prompt for reading and reporting and stall on rules that pull two ways.
 */
export function rulesFor(model: ModelRef | undefined): "default" | "gpt" {
  const name = model ? model.id.slice(model.id.lastIndexOf("/") + 1).toLowerCase() : "";
  return name.includes("gpt") || /^deepseek-(?:v4(?:[.-]1|p1)-)?flash(?:$|[-:@])/.test(name) ? "gpt" : "default";
}

/** How far the ulw-loop run of a session is, for the panel. Service name "ulwRun". */
export interface UlwRunState {
  goals: number;
  complete: number;
  /** Success criteria that have no passing proof yet. */
  open: number;
  /** The goal at work, if one is. */
  working?: string;
  /** A goal can still be worked on without the user. */
  runnable: boolean;
}

export const ulw: FeatureModule = {
  name: "ulw",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        keywords: { type: "boolean", description: "Turn ultrawork on when a message asks for it with the word ulw or ultrawork" },
        continue: { type: "boolean", description: "Carry on an unfinished ulw-loop run or ulw-execute plan" },
        todoReminder: { type: "boolean", description: "Ask an ultrawork session to weigh helpers when its first todo list starts" },
      },
    },
    defaults: { keywords: true, continue: true, todoReminder: true },
  },
  setup(api, shared) {
    const settings = () => shared.settings<{ keywords: boolean; continue: boolean; todoReminder: boolean }>("ulw");
    // Helper processes and sessions opened by another one follow their brief; a word in it is no request.
    const delegated = () =>
      Boolean(process.env[kibitzerRole] ?? process.env.MITDOL_OPENED_SESSION ?? process.env.PI_OPENED_SESSION);
    const loopOf = (session: Session) =>
      createLoop(session.cwd(), session.id(), () =>
        shared.hasService("goal") ? shared.service<GoalService>("goal").current() : undefined,
      );
    const worksOf = (session: Session) => createWorks(session.cwd(), session.id(), session.file());

    const armed = (session: Session): boolean => {
      const last: unknown = session.entries.list(entryType).at(-1)?.data;
      return isRecord(last) && last.armed === true;
    };
    const arm = (session: Session) => {
      if (!armed(session)) session.entries.append(entryType, { armed: true, reminded: false });
    };
    function directive(session: Session): string {
      if (armed(session)) return reminder;
      const skill = available("ultrawork", session);
      const own = skill && rulesFor(session.model.current()) === "gpt" ? join(dirname(skill.path), "references", "gpt.md") : undefined;
      const body =
        own !== undefined && existsSync(own)
          ? readPrivateText(own, 256 * 1024).trim()
          : shared.hasService("skills")
            ? shared.service<SkillsService>("skills").body("ultrawork", session.cwd())
            : undefined;
      if (body === undefined) return "";
      arm(session);
      return `<ultrawork-mode>\n${body}\n</ultrawork-mode>`;
    }
    const available = (name: string, session: Session) =>
      shared.hasService("skills")
        ? shared.service<SkillsService>("skills").list(session.cwd()).find((item) => item.name === name)
        : undefined;
    const talkedAbout = "If it is only being talked about, ignore this line.";
    /** The skills that research runs on. They are never named themselves, so they come with it. */
    const researchTools = [
      ["browser", 'reads its sources in a browser. Give every helper that gathers from the web skills: ["browser"], a graph node load_skills: ["browser"]'],
      ["ultimate-browsing", 'reaches pages that refuse the browser. Give a helper that needs such a page skills: ["ultimate-browsing"], a graph node load_skills: ["ultimate-browsing"]'],
    ] as const;
    /** What the message says about workflows, put into lines for the model. */
    function guidance(named: readonly Named[], message: string, session: Session): string[] {
      const found = named.flatMap((item) => {
        const skill = available(item.name, session);
        return skill ? [{ ...item, path: skill.path }] : [];
      });
      const graph = found.some((item) => item.name === "mass-ulw" && item.settled);
      const lines = found
        .filter((item) => item.settled || !item.loaded)
        .map(({ name, settled, loaded, path }) => {
          if (!settled)
            return `<numaru-skill-pointer>The message names ${name}. If the user asks to run it, read ${path} first and follow it. ${talkedAbout}</numaru-skill-pointer>`;
          const planning = name === "mass-ulw" ? join(dirname(path), "references", "planning.md") : undefined;
          const first = [loaded ? undefined : path, planning].filter((file) => file !== undefined).join(" and ");
          const how = planning
            ? "The work is done by graph runs of the workflow tool, one for each phase, with the order of the nodes in dependsOn. Doing it inline or with single task calls is not what was asked for. Where the ultrawork rules hand out work in another way, this mode decides."
            : graph
              ? "The rounds of the research are graph runs of the workflow tool, because mass-ulw was asked for as well."
              : "";
          return `<numaru-${name}-mode>The user asked for ${name} in so many words, so this turn runs by it: do not weigh whether it was meant. ${first ? `Before any other tool call read all of ${first} with the read tool. ` : ""}Follow the procedure of ${name}${loaded ? ", which is in the message" : ""}.${how ? ` ${how}` : ""}</numaru-${name}-mode>`;
        });
      const research = found.find((item) => item.name === "ulw-research");
      if (!research) return lines;
      for (const [name, use] of researchTools) {
        const skill = brings(message, name) ? undefined : available(name, session);
        if (!skill) continue;
        const read = `ead ${skill.path} together with the procedure of ulw-research: it ${use}; a team member gets this path in its prompt.`;
        lines.push(`<numaru-skill-pointer>${research.settled ? `R${read}` : `If the user asks to run ulw-research, r${read} ${talkedAbout}`}</numaru-skill-pointer>`);
      }
      return lines;
    }

    interface Open {
      key: string;
      message: string;
    }
    /** What this session still has to carry on. A plan goes before a loop run. */
    function pending(session: Session): Open | undefined {
      const work = worksOf(session).current();
      if (work && work.checklist.total > 0) {
        const { checklist, work: item } = work;
        return {
          key: JSON.stringify([item.id, item.updatedAt, checklist.completed, checklist.blocked]),
          message: `<numaru-ulw-execute>
This turn was started automatically: the plan "${item.name}" is not finished. Do not ask whether to go on.
- Plan: ${item.plan}
- Progress: ${checklist.completed} of ${checklist.total} done${checklist.blocked ? `, ${checklist.blocked} blocked` : ""}. ${checklist.remaining > 0 ? `Next: ${checklist.next}` : "No open checkbox is left."}
- Ledger: .numaru/ulw-execute/ledger.jsonl${item.worktree ? `\n- Work only inside ${item.worktree}` : ""}
1. Read the plan and the ledger first. They say what remains, not your memory.
2. ${checklist.remaining > 0 ? "Take the first open checkbox and every other one that does not depend on open work. Give independent parts to helpers." : `Run the final checks of the plan, then ulw_work {op:"complete"}.${checklist.blocked ? " Rows marked [~] are not met: the plan is delivered in part, so end the goal with goal_update blocked and name each of them." : ""}`}
3. ${item.light ? 'This plan runs with --light: a checkbox becomes [x] when its helper reports it done and the tests of that helper pass. When only the F rows are open, check once for the whole plan: its commands and one scenario on the real surface. Send failures back and check again; the same failure twice in a row or three failed checks end it with [~].' : 'Verify on the real surface before a checkbox becomes [x]. Mark what cannot be finished [~] and say why with ulw_work {op:"note"}.'}
4. ${item.light ? 'Record every one of these checks at the end' : "Record the proof"} with ulw_work {op:"note"} and go on. Use ulw_work {op:"pause"} only when nothing is left without the user.
</numaru-ulw-execute>`,
        };
      }
      const plan = loopOf(session).load();
      if (!plan || !runnable(plan)) return undefined;
      return {
        key: `loop ${plan.revision}`,
        message:
          '<numaru-ulw-loop>\nThis turn was started automatically: the ulw-loop run is not finished. Call ulw_loop {op:"status"}, follow its nextActions, and go on until the run is complete or safely checkpointed. Its state and ledger are the truth, not your memory.\n</numaru-ulw-loop>',
      };
    }

    let ended: unknown;
    let count = 0;
    let previous = "";
    /** Whether a tool did something since the last turn that this feature started. */
    let worked = false;
    let stopTold = false;
    const startOver = () => {
      ended = undefined;
      count = 0;
      previous = "";
      worked = false;
      stopTold = false;
    };
    /** Whether the goal or the todo feature carries the session on, or tells the user itself why it does not. */
    const othersSpeak = (): boolean => {
      if (shared.hasService("goal")) {
        const goal = shared.service<GoalService>("goal");
        if (goal.current()?.state === "active") return !goal.progress().paused;
      }
      return shared.hasService("todo") && shared.settings<{ continue: boolean }>("todo").continue && shared.service<TodoService>("todo").open().length > 0;
    };
    /** The turn this feature starts next, or why there is none. */
    function next(session: Session): Open | { skipped: string } {
      if (!settings().continue) return { skipped: "switched-off" };
      if (delegated()) return { skipped: "helper-session" };
      if (!finished(ended)) return { skipped: "terminal-outcome" };
      if (count >= continuationLimit) return { skipped: "continuation-cap-reached" };
      if (session.id() === undefined) return { skipped: "missing-context" };
      if (shared.service<WaitingService>("waiting").pending().total > 0) return { skipped: "background-work-pending" };
      const open = pending(session);
      if (!open) return { skipped: "not-continuable" };
      return open.key === previous && !worked ? { skipped: "stale-signature" } : open;
    }
    /** Asked by the goal and todo features too, so only one speaks. */
    const decide = (session: Session): Open | undefined => {
      const found = next(session);
      return "skipped" in found ? undefined : found;
    };
    const quietly = <T>(run: () => T): T | undefined => {
      try {
        return run();
      } catch {
        // An unreadable state file must not break the session; the tools report it when they are used.
        return undefined;
      }
    };
    shared.provide<UlwService>("ulw", {
      arm: () => arm(api.context().session),
      companions(command) {
        const named = readRequest(command).workflows;
        // With the keyword switched off only the command itself counts, not a name in its request.
        return guidance(settings().keywords ? named : named.filter((item) => item.loaded), command, api.context().session);
      },
      continues: () => quietly(() => decide(api.context().session)) !== undefined,
    });

    shared.provide("ulwRun", {
      current(): UlwRunState | undefined {
        const plan = quietly(() => loopOf(api.context().session).load());
        if (!plan) return undefined;
        const goals = plan.goals.filter((goal) => goal.steering !== "superseded");
        const working = goals.find((goal) => goal.status === "in_progress");
        return {
          goals: goals.length,
          complete: goals.filter((goal) => goal.status === "complete").length,
          open: goals.flatMap((goal) => goal.criteria).filter((criterion) => criterion.status !== "pass").length,
          ...(working ? { working: working.title } : {}),
          runnable: runnable(plan),
        };
      },
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown = false;
    const footer = (context: Context) => {
      const active = quietly(() => {
        const plan = loopOf(context.session).load();
        // The run counts while its goal is open; a goal closed by hand ends it on the screen too.
        const goalOpen = !shared.hasService("goal") || shared.service<GoalService>("goal").current()?.state === "active";
        return plan !== undefined && runnable(plan) && goalOpen;
      });
      if (!active) {
        clearTimeout(timer);
        timer = undefined;
        if (shown) context.ui.setStatus("ulw-loop", undefined);
        shown = false;
        return;
      }
      if (shown) return;
      shown = true;
      // Only a terminal shows motion. Elsewhere every change would be one more event for the program that listens.
      if (context.mode !== "tui") {
        context.ui.setStatus("ulw-loop", "⚡ ultraworking");
        return;
      }
      const draw = () => {
        const now = Date.now();
        context.ui.setStatus("ulw-loop", `⚡ ${frames[Math.floor(now / frameMs) % frames.length]} ultraworking`);
        timer = setTimeout(draw, frameMs - (now % frameMs));
        timer.unref();
      };
      draw();
    };

    api.on("session_start", (_event, context) => footer(context));
    api.on("session_shutdown", () => {
      clearTimeout(timer);
      timer = undefined;
      shown = false;
      // A run that ended with the session hands nothing on to the next one.
      startOver();
    });
    api.on("input", (event, context) => {
      if (event.source === "extension") return undefined;
      startOver();
      if (delegated()) return undefined;
      const { session } = context;
      const extra: string[] = [];
      if (settings().keywords) {
        const request = readRequest(event.text);
        // With the rules in the message only the note is missing. Without it they would all come again later.
        if (request.holdsRules && available("ultrawork", session)) arm(session);
        if (request.ultrawork) extra.push(directive(session));
        extra.push(...guidance(request.workflows, event.text, session));
      }
      const queued = event.streamingBehavior !== undefined;
      if (queued && quietly(() => pending(session)))
        extra.push("<numaru-ulw-active>An ultrawork run is in progress. Answer this message, then go on with the run from its recorded state.</numaru-ulw-active>");
      const added = extra.filter(Boolean);
      if (added.length === 0) return undefined;
      // A queued message is answered in a turn of its own, so the rules must travel inside it.
      if (queued) return { action: "transform" as const, text: [event.text, ...added].join("\n\n") };
      for (const line of added) session.sendMessage({ type: "ulw", text: line, display: false });
      return undefined;
    });
    api.on("session_compact", (_event, { session }) => {
      if (armed(session)) session.entries.append(entryType, { armed: false });
    });
    api.on("tool_result", (event, context) => {
      if (!event.isError && !stateTools.has(event.toolName)) worked = true;
      if (["ulw_loop", "goal_set", "goal_update"].includes(event.toolName)) footer(context);
      const op = isRecord(event.input) ? event.input.op : undefined;
      if (event.toolName !== "todo" || event.isError || (op !== "init" && op !== "append") || !settings().todoReminder) return undefined;
      const last: unknown = context.session.entries.list(entryType).at(-1)?.data;
      if (!isRecord(last) || last.armed !== true || last.reminded === true) return undefined;
      context.session.entries.append(entryType, { armed: true, reminded: true });
      return { content: [...event.content, { type: "text" as const, text: fanOut }] };
    });
    api.on("agent_end", (event) => {
      ended = event.messages;
    });
    api.on("agent_settled", (event, context) => {
      footer(context);
      if (event.aborted) ended = undefined;
      const open = quietly(() => next(context.session));
      ended = undefined;
      if (!open || "skipped" in open) {
        if (open) api.emit("ulw_continue_skipped", { reason: open.skipped, count });
        if (open?.skipped === "stale-signature" && !stopTold && context.ui.hasUI && !othersSpeak()) {
          stopTold = true;
          context.ui.notify(stopNotice, "warning");
        }
        return;
      }
      previous = open.key;
      worked = false;
      stopTold = false;
      count++;
      context.session.sendMessage({ type: "ulw-continue", text: open.message, display: false }, { triggerTurn: true });
    });

    const answer = async (signal: AbortSignal | undefined, run: () => Promise<unknown>) => {
      try {
        const value = await withCallSignal(signal, run);
        return textResult(JSON.stringify(value, null, 1), value);
      } catch (error) {
        if (error instanceof UlwError) return textResult(`${error.code}: ${error.message}`, { code: error.code }, true);
        const code = (error as NodeJS.ErrnoException).code;
        const message = error instanceof Error ? error.message : String(error);
        // The ledger line of a state that was not written is dropped later, so the call left nothing behind.
        if (code === "ENOSPC" || code === "EDQUOT")
          return textResult(`${message}\nThe disk is full. Free disk space, then make the same call again; nothing of this one was kept.`, { code }, true);
        return textResult(message, undefined, true);
      }
    };
    api.registerTool({
      name: "ulw_loop",
      description: `Durable goals of a ulw-loop run in this session: ${loopOps.join(", ")}. Read the ulw-loop skill first. Every answer names nextActions. The state is never edited by hand.`,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["op"],
        properties: {
          op: { type: "string", enum: [...loopOps] },
          brief: { type: "string", minLength: 1, maxLength: 60000 },
          goals: {
            type: "array",
            minItems: 1,
            maxItems: 60,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["title", "objective"],
              properties: { title: text, objective: text, successCriteria: criteria },
            },
          },
          mode: { type: "string", enum: ["aggregate", "per_story"] },
          force: { type: "boolean" },
          validationBatches: {
            type: "array",
            maxItems: 30,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["batchId", "memberIds", "finalGoalId"],
              properties: { batchId: text, memberIds: { type: "array", minItems: 2, items: text }, finalGoalId: text },
            },
          },
          retryFailed: { type: "boolean" },
          goalId: text,
          criterionId: text,
          status: { type: "string", enum: ["pass", "fail", "blocked", "complete", "failed"] },
          evidence: text,
          notes: text,
          artifacts: { type: "array", maxItems: 50, items: text },
          gate: { type: ["object", "string"] },
          kind: { type: "string", maxLength: 60 },
          rationale: text,
          title: text,
          objective: text,
          scenario: text,
          expectedEvidence: text,
          userModel: { type: "string", maxLength: 20 },
          children: {
            type: "array",
            maxItems: 30,
            items: { type: "object", additionalProperties: false, required: ["title", "objective"], properties: { title: text, objective: text } },
          },
          order: { type: "array", maxItems: 100, items: text },
          successCriteria: criteria,
        },
      },
      execute: (args, context) => answer(context.signal, () => loopOf(context.session).run(String(args.op), args)),
    });
    api.registerTool({
      name: "ulw_work",
      description:
        "The plan this session executes (ulw-execute): plans and list to look, start to take up a plan file with checkboxes, note to record proof, then complete, pause or abandon. Progress is read from the checkboxes.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["op"],
        properties: {
          op: { type: "string", enum: ["status", "plans", "list", "start", "note", "complete", "pause", "abandon"] },
          plan: text,
          worktree: text,
          light: { type: "boolean", description: "For start, only when the user asked for --light: one check at the end instead of one for every row" },
          text,
        },
      },
      execute: (args, context) =>
        answer(context.signal, async () => {
          const works = worksOf(context.session);
          const note = typeof args.text === "string" ? args.text : undefined;
          switch (args.op) {
            case "plans":
              return works.plans();
            case "list":
              return works.list();
            case "start":
              if (typeof args.plan !== "string") throw new UlwError("ULW_ARGUMENT_MISSING", "plan is required.");
              await works.start(args.plan, typeof args.worktree === "string" ? args.worktree : undefined, typeof args.light === "boolean" ? args.light : undefined);
              return works.current();
            case "note":
              if (!note) throw new UlwError("ULW_ARGUMENT_MISSING", "text is required.");
              await works.note(note);
              return works.current();
            case "complete": {
              const work = await works.set("completed", note);
              if (!work.unmet) return work;
              return {
                ...work,
                partial: `Delivered in part: ${work.unmet.length} row(s) marked [~] are not met. Do not report success. End the goal, if one is active, with goal_update {state:"blocked", reason} that names them, and list each one with what is missing in your report.`,
              };
            }
            case "pause":
              return works.set("paused", note);
            case "abandon":
              return works.set("abandoned", note);
            default:
              return works.current() ?? { none: true, plans: works.plans() };
          }
        }),
    });
  },
};
