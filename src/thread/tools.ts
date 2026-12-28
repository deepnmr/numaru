// The two tools of the agent. One covers the sessions of this computer, the other the chats a session is bound to.
import { textResult, type JsonSchema, type Tool } from "../contract.ts";
import { answer, fail, Refusal, type Failure } from "./errors.ts";
import { levels, type Gateway, type SendInput, type Target } from "./gateway.ts";
import type { HostedRequest } from "./hosting.ts";
import * as limits from "./limits.ts";
import { events, platforms, requestKinds, statuses, type BindInput, type Event, type RequestKind } from "./relay.ts";
import type { Receiver } from "./receiver.ts";

const words = (description: string, maxLength = 256): JsonSchema => ({ type: "string", minLength: 1, maxLength, description });
const whole = (description: string, minimum: number, maximum?: number): JsonSchema => ({ type: "integer", minimum, ...(maximum === undefined ? {} : { maximum }), description });
const choice = (values: readonly string[], description: string): JsonSchema => ({ type: "string", enum: values, description });
const all_scope: JsonSchema = { type: "boolean", description: "Also sessions of other workspaces. Only when the user asked for that" };
const idempotency_key = words("A repeated call with the same key gets the first result instead of acting twice");

type Args = Record<string, unknown>;
/** What each op needs. Everything else it can use is optional. */
type Needs<Op extends string> = Record<Op, readonly string[]>;

const threadNeeds = {
  list: [],
  read: ["thread"],
  send: ["thread", "message"],
  handoff: ["thread", "message"],
  create: [],
  interrupt: ["thread"],
  rename: ["thread", "name"],
  set_model: ["thread", "model"],
  set_reasoning: ["thread", "level"],
} satisfies Needs<string>;
const relayNeeds = {
  bind: ["platform", "account_id", "chat_id"],
  unbind: ["binding_id", "expected_revision"],
  rebind: ["binding_id", "expected_revision", "session"],
  bindings: [],
  report: ["kind", "text"],
  outbox: ["binding_id"],
  ack: ["binding_id", "cursor"],
  answer: ["binding_id", "reply_token", "text"],
} satisfies Needs<string>;

function tool<Op extends string>(name: string, description: string, needs: Needs<Op>, properties: Record<string, JsonSchema>, run: (op: Op, args: Args) => Promise<unknown>): Tool {
  return {
    name,
    description,
    parameters: { type: "object", additionalProperties: false, required: ["op"], properties: { op: { type: "string", enum: Object.keys(needs) }, ...properties } },
    async execute(args) {
      const op = args.op as Op;
      const missing = (needs[op] ?? []).filter((field) => args[field] === undefined);
      const result = missing.length > 0 ? fail("invalid_arguments", `op ${op} needs ${missing.join(" and ")}.`) : await answer(() => run(op, args));
      return textResult(JSON.stringify(result), result, (result as Partial<Failure>).kind === "error");
    },
  };
}

export interface ToolPorts {
  gateway: () => Gateway;
  receiver: Receiver;
  /** Id of this session. */
  session: () => string;
  hosted: () => Pick<HostedRequest, "agentDir" | "model">;
}
export function createTools({ gateway, receiver, session, hosted }: ToolPorts): Tool[] {
  const principal = () => `session:${session()}`;
  const threads = tool<keyof typeof threadNeeds>(
    "thread",
    `Work with the user's other nmr sessions on this computer: separate conversations, not helpers of yours (for those use task). list shows the open ones; read shows what was said; send writes to one, also when it is closed: it takes the message at its next start; handoff passes the work on and with match fuzzy finds a session by a name that is only close; create starts one without a terminal, which gets its first request through send; interrupt stops its turn; rename, set_model and set_reasoning change it. A session does not answer a message by itself: read it later.`,
    threadNeeds,
    {
      thread: words("Id or exact name from list, or self"),
      message: words(`What to tell it, at most ${limits.toolMessageBytes / 1024} KB. Say who you are and what you need`, limits.toolMessageBytes),
      delivery: choice(["auto", "steer", "follow_up"], "auto (default) and follow_up start a turn when it is idle and else wait for the end of the running one; steer enters the running turn"),
      expected_turn_id: words("For steer: the turn_id from list"),
      match: choice(["exact", "fuzzy"], "For handoff"),
      name: words("For create and rename", 200),
      cwd: words("For create: its folder; default is yours", 4096),
      fork_from: words("For create: a session whose conversation it starts with"),
      skills: { type: "array", minItems: 1, maxItems: 16, items: { type: "string", minLength: 1, maxLength: 64 }, description: "For create: names of installed skills it follows from the start" },
      turn_id: words("For interrupt: stop only this turn"),
      model: words("For set_model: provider/id, id, or a part of the id"),
      provider: words("For set_model: only models of this provider"),
      level: choice(levels, "For set_reasoning"),
      cursor: words("For read: next_cursor of the part before", 1000),
      max_bytes: whole(`For read: size of the part, default ${limits.readDefaultBytes}`, 1, limits.readMaxBytes),
      all_scope,
      idempotency_key,
    },
    async (op, args) => {
      const to = gateway();
      if (typeof args.message === "string" && Buffer.byteLength(args.message) > limits.toolMessageBytes)
        throw new Refusal("message_too_large", `The message has more than ${limits.toolMessageBytes} bytes.`);
      switch (op) {
        case "list":
          return to.list(args.all_scope === true);
        case "read":
          return to.read(args as unknown as Target);
        case "send":
          return to.send(args as unknown as SendInput);
        case "handoff":
          return to.handoff(args as unknown as SendInput);
        case "create":
          return to.create({ name: args.name, cwd: args.cwd, fork_from: args.fork_from, skills: args.skills, idempotency_key: args.idempotency_key } as Parameters<Gateway["create"]>[0], hosted());
        case "interrupt":
          return to.interrupt(args as unknown as Target);
        case "rename":
          return to.rename(args as unknown as Target & { name: string });
        case "set_model":
          return to.setModel(args as unknown as Target & { model: string });
        case "set_reasoning":
          return to.setReasoning(args as unknown as Target & { level: string });
      }
    },
  );
  const relay = tool<keyof typeof relayNeeds>(
    "thread_relay",
    `Connect a session with a chat outside (${platforms.join(", ")}). bind attaches a chat, unbind and rebind need the revision that bindings shows. report posts to the chat of the message you are answering: a milestone, a report, a question, or a completion that is written when your work ends. The answer to a question comes back to you as a message. outbox, ack and answer are for programs that carry the texts to the platform.`,
    relayNeeds,
    {
      binding_id: words("From bind or bindings"),
      session: words("Id or name of the session; default is this one"),
      platform: choice(platforms, "custom stands for any other program"),
      account_id: words("Account of the bot"),
      chat_id: words("Channel, group or direct chat"),
      thread_id: words("Thread in the chat; default @chat is the whole chat"),
      root_message_id: words("Message the thread began with"),
      progress_message_id: words("Existing message that milestones change"),
      direction: { type: "object", additionalProperties: false, required: ["inbound", "outbound"], properties: { inbound: { type: "boolean" }, outbound: { type: "boolean" } }, description: "Default both" },
      inbound_mode: choice(["auto", "follow_up"], "Most a message from the chat may ask for"),
      outbound_events: { type: "array", maxItems: 4, items: { type: "string", enum: events }, description: "Default all" },
      policy_id: words("Label for the connecting program"),
      ttl_seconds: { type: ["integer", "null"], minimum: 1, description: "Default one week; null never ends" },
      expected_revision: whole("Revision you know", 1),
      status: choice(statuses, "For bindings"),
      page: words("For bindings: next_cursor of the page before", 1000),
      limit: whole("Rows of bindings (at most 200) or outbox (at most 500)", 1, limits.outboxPage.most),
      kind: choice(events, "For report"),
      text: words("Text of the report or of the answer", limits.relayTextBytes),
      request_id: words("For a question about something a session without a terminal waits for: request_id from thread op list"),
      request_kind: choice(requestKinds, "For a question: the form of its answer; confirm takes yes or no"),
      cursor: whole("For outbox: read after this row. For ack: the last row that was posted", 0),
      provider_message_id: words("For ack: id of the posted message"),
      reply_token: words("For answer: token of the question", 4000),
      all_scope,
      idempotency_key,
    },
    async (op, args) => {
      const to = gateway();
      const key = args.idempotency_key as string | undefined;
      const id = args.binding_id as string;
      const revision = args.expected_revision as number;
      const named = () => to.sessionId(args.session as string | undefined, args.all_scope === true);
      switch (op) {
        case "bind":
          return to.relay.bind(principal(), await named(), args as unknown as BindInput, key);
        case "unbind":
          return to.relay.unbind(principal(), id, revision, key);
        case "rebind":
          return to.relay.rebind(principal(), id, revision, await named(), key);
        case "bindings":
          return to.relay.bindings(
            { ...(args as Record<string, string>), session: args.session === undefined ? undefined : await named() },
            args.page as string | undefined,
            args.limit as number | undefined,
          );
        case "report": {
          const event = args.kind as Event;
          const kind = args.request_kind as RequestKind | undefined;
          const own = event === "question" && args.request_id === undefined ? receiver.ask(kind ?? "question", key) : undefined;
          const { origins, typed } = receiver.present();
          const reported = await answer(async () =>
            to.relay.report(
              principal(),
              {
                session: session(),
                binding_id: args.binding_id as string | undefined,
                ...(args.binding_id === undefined ? { origins, typed } : {}),
                event,
                text: args.text as string,
                request_id: (args.request_id as string | undefined) ?? own,
                request_kind: kind,
              },
              key,
            ),
          );
          if (reported.kind === "error") {
            if (own) receiver.forget(own);
          } else if (reported.armed) await receiver.promised(session());
          return reported;
        }
        case "outbox":
          return to.relay.outbox(id, args.cursor as number | undefined, args.limit as number | undefined);
        case "ack":
          return to.relay.ack(id, args.cursor as number, args.provider_message_id as string | undefined);
        case "answer":
          return to.relay.answer(id, args.reply_token as string, args.text as string);
      }
    },
  );
  return [threads, relay];
}
