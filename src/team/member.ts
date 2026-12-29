// The member's side of a team: runs inside the worker process, reads its own mailbox and can write to the others.
import { randomUUID } from "node:crypto";
import type { Api, FeatureModule } from "../contract.ts";
import { textResult } from "../contract.ts";
import { withCallSignal } from "../core/call-signal.ts";
import { isRecord } from "../core/private-files.ts";
import { createMailbox, createSeen, mailEntry, post } from "./mail.ts";
import { leadName } from "./spec.ts";

/** Tells a worker process which member of which team it is. */
export const memberVariable = "NUMARU_TEAM_MEMBER";
export interface MemberIdentity {
  dir: string;
  name: string;
  members: string[];
}
const pollMs = 1000;
const confirmMs = 100;

export function memberIdentity(raw = process.env[memberVariable]): MemberIdentity | undefined {
  if (!raw) return undefined;
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || typeof value.dir !== "string" || typeof value.name !== "string" || !Array.isArray(value.members) || !value.members.includes(value.name))
    throw new Error(`${memberVariable} is not readable.`);
  return value as unknown as MemberIdentity;
}

/** Reads a mailbox once a second, and more often while something waits to be confirmed. */
export function pollMailbox(api: Api, poll: () => Promise<void>, waiting: () => number, report: string): () => void {
  let last = 0;
  let failed = "";
  const timer = setInterval(() => {
    if (waiting() === 0 && Date.now() - last < pollMs) return;
    last = Date.now();
    poll().then(
      () => (failed = ""),
      (error: unknown) => {
        const message = String(error);
        if (message !== failed) api.emit(report, { error: message });
        failed = message;
      },
    );
  }, confirmMs);
  timer.unref();
  return () => clearInterval(timer);
}

export const teamMember: FeatureModule = {
  name: "team-member",
  setup(api) {
    const self = memberIdentity();
    if (!self) return;
    const mailbox = createMailbox({
      team: self.dir,
      receiver: self.name,
      seen: createSeen(() => api.context().session).has,
      inject: (text) => api.context().session.sendMessage({ type: mailEntry, text, display: false }, { triggerTurn: true, deliverAs: "steer" }),
    });
    let stop: (() => void) | undefined;
    api.on("session_start", () => {
      stop?.();
      stop = pollMailbox(api, mailbox.poll, mailbox.waiting, "team_mail_failed");
    });
    api.on("session_shutdown", () => stop?.());
    api.registerTool({
      name: "task_send",
      description: `Write to another member of the team, or to the lead as "${leadName}". The message waits in the mailbox and reaches the other during its turn or wakes it.`,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["to", "message"],
        properties: {
          to: { type: "string", minLength: 1, maxLength: 100, description: `Member name or ${leadName}` },
          message: { type: "string", minLength: 1, maxLength: 100000 },
          summary: { type: "string", minLength: 1, maxLength: 200, description: "One line about the message" },
        },
      },
      execute: (args, { signal }) => withCallSignal(signal, async () => {
        const to = String(args.to);
        const known = [leadName, ...self.members.filter((name) => name !== self.name)];
        if (!known.includes(to)) return textResult(`Nobody here is called "${to}". You can write to: ${known.join(", ")}.`, undefined, true);
        const id = randomUUID();
        try {
          await post(
            self.dir,
            { id, from: self.name, to, kind: "message", body: String(args.message), timestamp: Date.now(), ...(typeof args.summary === "string" ? { summary: args.summary } : {}) },
            [to],
          );
        } catch (error) {
          return textResult(error instanceof Error ? error.message : String(error), undefined, true);
        }
        return textResult(`Sent to ${to} (message ${id}).`, { id, to });
      }),
    });
  },
};
