// Ultrawork: arms on a request in plain words, keeps the state of loop runs and plans, and carries both on by itself.
import type { Context, FeatureModule, Session } from "../contract.ts";
import { textResult } from "../contract.ts";
import { kibitzerRole } from "../core/launch.ts";
import { isRecord } from "../core/private-files.ts";
import type { GoalService, SkillsService, UlwService, WaitingService } from "../services.ts";
import { readRequest } from "./keywords.ts";
import { createLoop, loopOps, runnable } from "./loop.ts";
import { UlwError } from "./store.ts";
import { createWorks } from "./work.ts";

const entryType = "ulw-armed";
const continuationLimit = 8;
const frames = ["⚡ ultraworking", "⚡ ultraworking.", "⚡ ultraworking..", "⚡ ultraworking..."];

const reminder =
  "<numaru-ultrawork-reminder>Ultrawork is already on in this session. The ultrawork rules above still apply: read them again and go on.</numaru-ultrawork-reminder>";
const fanOut = `<numaru-todo-reminder>
Ultrawork is on and this list has just been started. Before the first item:
1. Weigh the items: how many, how large, which touch the same files.
2. Decide whether helpers pay off. Parts that are independent and write to different files can run side by side; small or entangled parts are faster done here.
3. Tell the user the decision and its reason, whichever way it goes, with the category of each part you hand out.
4. Keep the list true: start and finish items the moment it happens, add what you discover, drop what is obsolete.
</numaru-todo-reminder>`;

/** Whether the run that just ended is a finished answer. A failed, cut or aborted one is not carried on. */
export function finished(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  const last = messages.findLastIndex((message) => isRecord(message) && message.role === "assistant");
  const answer: unknown = messages[last];
  if (!isRecord(answer)) return false;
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

export const ulw: FeatureModule = {
  name: "ulw",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        keywords: { type: "boolean", description: "Turn ultrawork on when a message asks for it with the word ulw or ultrawork" },
        continue: { type: "boolean", description: "Carry on an unfinished ulw-loop run or ulw-execute plan" },
      },
    },
    defaults: { keywords: true, continue: true },
  },
  setup(api, shared) {
    const settings = () => shared.settings<{ keywords: boolean; continue: boolean }>("ulw");
    // Helper processes and sessions opened by another one follow their brief; a word in it is no request.
    const delegated = () =>
      Boolean(process.env[kibitzerRole] ?? process.env.MITDOL_OPENED_SESSION ?? process.env.PI_OPENED_SESSION);
    const loopOf = (session: Session) =>
      createLoop(session.cwd(), session.id(), () =>
        shared.hasService("goal") ? shared.service<GoalService>("goal").current() : undefined,
      );
    const worksOf = (session: Session) => createWorks(session.cwd(), session.id());

    const armed = (session: Session): boolean => {
      const last: unknown = session.entries.list(entryType).at(-1)?.data;
      return isRecord(last) && last.armed === true;
    };
    const arm = (session: Session) => {
      if (!armed(session)) session.entries.append(entryType, { armed: true, reminded: false });
    };
    function directive(session: Session): string {
      if (armed(session)) return reminder;
      const body = shared.hasService("skills") ? shared.service<SkillsService>("skills").body("ultrawork", session.cwd()) : undefined;
      if (body === undefined) return "";
      arm(session);
      return `<ultrawork-mode>\n${body}\n</ultrawork-mode>`;
    }
    const available = (name: string, session: Session) =>
      shared.hasService("skills")
        ? shared.service<SkillsService>("skills").list(session.cwd()).find((item) => item.name === name)
        : undefined;
    function pointer(name: string, session: Session): string {
      const skill = available(name, session);
      return skill
        ? `<numaru-skill-pointer>The message names ${name}. If the user asks to run it, read ${skill.path} first and follow it. If it is only being talked about, ignore this line.</numaru-skill-pointer>`
        : "";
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
3. Verify on the real surface before a checkbox becomes [x]. Mark what cannot be finished [~] and say why with ulw_work {op:"note"}.
4. Record the proof with ulw_work {op:"note"} and go on. Use ulw_work {op:"pause"} only when nothing is left without the user.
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
    /** The turn this feature starts next, or undefined. Asked by the goal and todo features too, so only one speaks. */
    function decide(session: Session): Open | undefined {
      if (!settings().continue || delegated() || count >= continuationLimit || !finished(ended)) return undefined;
      if (shared.service<WaitingService>("waiting").pending().total > 0) return undefined;
      const open = pending(session);
      return open && open.key !== previous ? open : undefined;
    }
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
      continues: () => quietly(() => decide(api.context().session)) !== undefined,
    });

    let timer: ReturnType<typeof setInterval> | undefined;
    const footer = (context: Context) => {
      const active = quietly(() => {
        const plan = loopOf(context.session).load();
        return plan !== undefined && runnable(plan);
      });
      if (!active) {
        if (timer) {
          clearInterval(timer);
          timer = undefined;
          context.ui.setStatus("ulw-loop", undefined);
        }
        return;
      }
      if (timer) return;
      let frame = 0;
      context.ui.setStatus("ulw-loop", frames[0]);
      timer = setInterval(() => context.ui.setStatus("ulw-loop", frames[++frame % frames.length]), 320);
      timer.unref();
    };

    api.on("session_start", (_event, context) => footer(context));
    api.on("session_shutdown", () => {
      clearInterval(timer);
      timer = undefined;
    });
    api.on("input", (event, context) => {
      if (event.source === "extension") return undefined;
      count = 0;
      previous = "";
      ended = undefined;
      if (delegated()) return undefined;
      const { session } = context;
      const extra: string[] = [];
      if (settings().keywords) {
        const request = readRequest(event.text);
        // With the rules in the message only the note is missing. Without it they would all come again later.
        if (request.holdsRules && available("ultrawork", session)) arm(session);
        if (request.ultrawork) extra.push(directive(session));
        extra.push(...request.workflows.map((name) => pointer(name, session)));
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
      if (event.toolName === "ulw_loop") footer(context);
      const op = isRecord(event.input) ? event.input.op : undefined;
      if (event.toolName !== "todo" || event.isError || (op !== "init" && op !== "append")) return undefined;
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
      const open = quietly(() => decide(context.session));
      ended = undefined;
      if (!open) return;
      previous = open.key;
      count++;
      context.session.sendMessage({ type: "ulw-continue", text: open.message, display: false }, { triggerTurn: true });
    });

    const answer = async (run: () => Promise<unknown>) => {
      try {
        const value = await run();
        return textResult(JSON.stringify(value, null, 1), value);
      } catch (error) {
        if (error instanceof UlwError) return textResult(`${error.code}: ${error.message}`, { code: error.code }, true);
        return textResult(error instanceof Error ? error.message : String(error), undefined, true);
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
      execute: (args, context) => answer(() => loopOf(context.session).run(String(args.op), args)),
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
          text,
        },
      },
      execute: (args, context) =>
        answer(async () => {
          const works = worksOf(context.session);
          const note = typeof args.text === "string" ? args.text : undefined;
          switch (args.op) {
            case "plans":
              return works.plans();
            case "list":
              return works.list();
            case "start":
              if (typeof args.plan !== "string") throw new UlwError("ULW_ARGUMENT_MISSING", "plan is required.");
              await works.start(args.plan, typeof args.worktree === "string" ? args.worktree : undefined);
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
