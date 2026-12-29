// The tools of the agent: eleven for the sessions of this computer, eight for the chats a session is bound to. They are
// deferred: a request carries none of them until the model has looked for one with `tool_search`.
import { textResult, type JsonSchema, type Tool } from "../contract.ts";
import { withCallSignal } from "../core/call-signal.ts";
import { answer, Refusal, type Failure } from "./errors.ts";
import { levels, states, type CloseInput, type CreateFrom, type Gateway, type ReadInput, type SendInput, type Target } from "./gateway.ts";
import * as limits from "./limits.ts";
import { events, platforms, requestKinds, statuses, type BindInput, type Event, type RequestKind } from "./relay.ts";
import type { Receiver } from "./receiver.ts";

type Properties = Record<string, JsonSchema>;
const words = (description: string, maxLength = 256): JsonSchema => ({ type: "string", minLength: 1, maxLength, description });
const whole = (description: string, minimum: number, maximum?: number): JsonSchema => ({ type: "integer", minimum, ...(maximum === undefined ? {} : { maximum }), description });
const choice = (values: readonly string[], description: string): JsonSchema => ({ type: "string", enum: values, description });

const all_scope: JsonSchema = { type: "boolean", description: "Also sessions of other workspaces. Only when the user asked for that" };
const idempotency_key = words("A repeated call with the same key gets the first result instead of acting twice");
const thread = words("Id, the first 8 or more characters of an id, or exact name from thread_list, or self");
const session = words("Id or name of the session; default is this one");
const binding_id = words("From thread_bind or thread_bindings");
const expected_revision = whole("Revision you know from thread_bindings; a binding that changed since is left alone", 1);
const delivering: Properties = {
  message: words(`What to tell it, at most ${limits.toolMessageBytes / 1024} KB. Say who you are and what you need`, limits.toolMessageBytes),
  delivery: choice(["auto", "steer", "follow_up"], "auto (default) starts a turn when it is idle and else enters the running one; follow_up waits for the end of the running turn; steer is only for the turn you name"),
  expected_turn_id: words("For steer: the turn_id from thread_list"),
  all_scope,
  idempotency_key,
  collapse_key: words("For a message you send again and again, such as a status: it replaces your earlier one under this key that the session has not read yet. When the session already holds that one, this text is left out and the answer says collapsed", 200),
};
const place: Properties = {
  platform: choice(platforms, "custom stands for any other program"),
  account_id: words("Account of the bot"),
  chat_id: words("Channel, group or direct chat"),
  thread_id: words("Thread in the chat; @chat is the whole chat"),
};

type Args = Record<string, unknown>;
export interface ToolPorts {
  gateway: () => Gateway;
  receiver: Receiver;
  /** Id of this session. */
  session: () => string;
  hosted: () => CreateFrom;
}
export function createTools({ gateway, receiver, session: self, hosted }: ToolPorts): Tool[] {
  const tools: Tool[] = [];
  /** `search` holds the words a user might say; the model does not see them. */
  function add(name: string, description: string, search: string, required: readonly string[], properties: Properties, run: (args: Args, signal: AbortSignal | undefined) => unknown): void {
    tools.push({
      name,
      description,
      exposure: "deferred",
      searchText: search,
      parameters: { type: "object", additionalProperties: false, required, properties },
      async execute(args, { signal }) {
        const result = await answer(() => withCallSignal(signal, async () => run(args, signal)));
        return textResult(JSON.stringify(result), result, (result as Partial<Failure>).kind === "error");
      },
    });
  }
  const principal = () => `session:${self()}`;
  const relay = () => gateway().relay;
  const key = (args: Args) => args.idempotency_key as string | undefined;
  const named = (args: Args) => gateway().sessionId(args.session as string | undefined, args.all_scope === true);
  function checkSize({ message }: Args): void {
    if (Buffer.byteLength(String(message)) > limits.toolMessageBytes) throw new Refusal("message_too_large", `The message has more than ${limits.toolMessageBytes} bytes.`);
  }

  add(
    "thread_list",
    "List the user's open nmr sessions with id, name, state, model and turn. These are separate conversations, not helpers of yours; for those use task.",
    "which sessions are open, my other sessions, find a session by name",
    [],
    {
      query: words("Only sessions with this in their id, name or folder"),
      state: { type: "array", minItems: 1, items: { type: "string", enum: states }, description: "Only sessions in one of these states; without it every state but archived" },
      children_of: words("Only the sessions this one opened with thread_create, in every workspace; self for yours. Each row names its opener as created_by"),
      limit: whole("Most sessions to list; rows_omitted counts the others", 1),
      all_scope,
    },
    (args) => gateway().list(args),
  );
  add(
    "thread_read",
    "Read what was said in another session, open or saved: its latest part, always with the last message, or what lies after or before a cursor. This is how you get the answer to a message you sent; with wait_ms it waits until the session is done.",
    "transcript of another session, what did the other session say, its output, check its progress, wait until it is finished",
    ["thread"],
    {
      thread,
      wait_ms: whole("Wait up to this long for the session to finish its turn, then read; wait tells how that went", 0, limits.waitMostMs),
      cursor: words("next_cursor for what came after a part, older_cursor for what came before it", 1000),
      from_start: { type: "boolean", description: "Begin with the first message. Not with cursor" },
      limit: whole(`Most messages of the part, default ${limits.readTailItems} for the latest ones, at most ${limits.readMostItems}`, 1),
      max_bytes: whole(`Size of the part, default ${limits.readDefaultBytes}`, 1, limits.readMaxBytes),
      delivery_id: words("Only tell what became of this message of yours to that session"),
      all_scope,
    },
    (args, signal) => gateway().read(args as unknown as ReadInput, signal),
  );
  add(
    "thread_send",
    "Write to another session. An idle one starts on it at once, a busy one takes it into the running turn; a closed one without a terminal is started again for it, one with a terminal takes it at its next start. It does not answer by itself: read it with thread_read and wait_ms.",
    "message another session, tell the other session, talk to that session, ask the session called",
    ["thread", "message"],
    { thread, ...delivering },
    (args) => {
      checkSize(args);
      return gateway().send(args as unknown as SendInput);
    },
  );
  add(
    "thread_handoff",
    "Pass the present work on to a session that knows about it. With match fuzzy a name that is only close is enough, when one session is clearly the closest.",
    "hand this over, reopen the earlier session, continue in the old conversation, pass it on",
    ["thread", "message"],
    { thread: words("Id or name; with fuzzy a part of the name"), match: choice(["exact", "fuzzy"], "Default exact"), ...delivering },
    (args) => {
      checkSize(args);
      return gateway().handoff(args as unknown as SendInput);
    },
  );
  add(
    "thread_create",
    "Open another session beside this one. It has no terminal, outlives yours, and starts on prompt; more goes through thread_send. It closes after a while of rest and a message starts it again. For a part of your own work use task instead.",
    "new session, second session in parallel, start another conversation, fork a session",
    [],
    {
      prompt: words(`Its first request, at most ${limits.toolMessageBytes / 1024} KB. The field prompt of the result tells whether it arrived`, limits.toolMessageBytes),
      name: words("Name nobody else has", 200),
      model: words("provider/id; default is your model"),
      reasoning: choice(levels, "How much it thinks; the result tells the level its model really uses"),
      cwd: words("Its folder; default is yours", 4096),
      fork_from: words("Session whose conversation it starts with"),
      skills: { type: "array", minItems: 1, maxItems: 16, items: { type: "string", minLength: 1, maxLength: 64 }, description: "Names of installed skills it follows from the start" },
      worktree: {
        type: "object",
        additionalProperties: false,
        properties: {
          branch: words("New branch it works on; must not exist. Default numaru/thread-<time>", 200),
          base: words("Commit, branch or tag the branch starts at. Default HEAD", 200),
        },
        description: "Start it in a new git worktree of the repository at cwd, on a new branch; thread.worktree in the result names path, branch and base. Nothing is opened when that fails",
      },
      idempotency_key,
    },
    (args) => gateway().create(args as Parameters<Gateway["create"]>[0], hosted()),
  );
  add(
    "thread_interrupt",
    "Stop the running turn of another session and the background commands, tasks and helpers that turn started; background lists them. An idle one stays as it is.",
    "halt a session, cancel what the other session does, stop that agent",
    ["thread"],
    { thread, turn_id: words("Stop only this turn"), all_scope, idempotency_key },
    (args) => gateway().interrupt(args as unknown as Target),
  );
  add(
    "thread_close",
    "Close a session without a terminal, by default this one. One with messages it has not read is refused, naming them; force closes it anyway and lists them in dropped_deliveries. graceful lets the running turn end first.",
    "close session, end the other session, shut down that helper session, close this session when done",
    [],
    {
      thread: words("Id or name; default is this session (self), which closes when its turn ends"),
      force: { type: "boolean", description: "Close even with unread messages; the running turn is stopped and they are dropped" },
      graceful: { type: "boolean", description: "New messages are refused, waiting ones go back to their senders, the running turn may end" },
      wait_ms: whole(`How long a graceful close waits for the turn, default ${limits.closeWaitMs}`, 1, limits.closeMostMs),
      all_scope,
      idempotency_key,
    },
    (args) => gateway().close(args as CloseInput),
  );
  add(
    "thread_retract",
    "Withdraw a message you sent to another session before it begins on it, by the delivery_id thread_send answered. Once it began the answer is too_late with its status.",
    "take back a message, withdraw what I sent, cancel a queued follow-up",
    ["thread", "delivery_id"],
    { thread, delivery_id: words("From thread_send"), all_scope },
    (args) => gateway().retract(args as unknown as Target & { delivery_id: string }),
  );
  add(
    "thread_rename",
    "Give an open session another name, by default this one. Its id stays.",
    "rename session, call the session something else, session title, name this session",
    ["name"],
    { thread, name: words("Name nobody else has", 200), all_scope, idempotency_key },
    (args) => gateway().rename(args as unknown as { name: string }),
  );
  add(
    "thread_set_model",
    "Switch an open session to another model.",
    "change model of a session, cheaper model, stronger model, use a different model there",
    ["thread", "model"],
    {
      thread,
      model: words("provider/id, id, or a part of the id; a level may follow a colon, as in provider/id:high"),
      reasoning: choice(levels, "Level it thinks at with the new model, instead of the colon"),
      provider: words("Only models of this provider"),
      all_scope,
      idempotency_key,
    },
    (args) => gateway().setModel(args as unknown as Target & { model: string }),
  );
  add(
    "thread_set_reasoning",
    "Set how much an open session thinks before it answers.",
    "reasoning level, thinking effort, think harder, think less",
    ["thread", "level"],
    {
      thread,
      level: choice(levels, "A level its model does not support is refused with the list of those it does"),
      scope: choice(["session", "turn"], "session (default) keeps it; turn goes back when the running or next turn ends"),
      all_scope,
      idempotency_key,
    },
    (args) => gateway().setReasoning(args as unknown as Target & { level: string }),
  );

  add(
    "thread_bind",
    "Attach a chat outside to a session: what people write there reaches the session, its reports go there. A program of the user carries the texts.",
    "connect a chat, link discord, telegram or slack thread to this session",
    ["platform", "account_id", "chat_id"],
    {
      ...place,
      session,
      root_message_id: words("Message the thread began with"),
      progress_message_id: words("Existing message that milestones change"),
      direction: { type: "object", additionalProperties: false, required: ["inbound", "outbound"], properties: { inbound: { type: "boolean" }, outbound: { type: "boolean" } }, description: "Default both" },
      inbound_mode: choice(["auto", "follow_up"], "Most a message from the chat may ask for"),
      outbound_events: { type: "array", maxItems: 4, items: { type: "string", enum: events }, description: "Default all" },
      policy_id: words("Label for the connecting program"),
      ttl_seconds: { type: ["integer", "null"], minimum: 1, description: "Default one week; null never ends" },
      all_scope,
      idempotency_key,
    },
    async (args) => relay().bind(principal(), await named(args), args as unknown as BindInput, key(args)),
  );
  add(
    "thread_unbind",
    "Detach a chat from its session.",
    "disconnect the chat, unlink discord, close the chat connection",
    ["binding_id", "expected_revision"],
    { binding_id, expected_revision, idempotency_key },
    (args) => relay().unbind(principal(), args.binding_id as string, args.expected_revision as number, key(args)),
  );
  add(
    "thread_rebind",
    "Move a chat to another session. Messages still waiting for the old one are refused.",
    "reassign the chat, let another session serve the chat",
    ["binding_id", "expected_revision", "session"],
    { binding_id, expected_revision, session, all_scope, idempotency_key },
    async (args) => relay().rebind(principal(), args.binding_id as string, args.expected_revision as number, await named(args), key(args)),
  );
  add(
    "thread_bindings",
    "List which chats are attached to which sessions, with their revisions.",
    "connected chats, chat bindings, binding id and revision",
    [],
    { session, ...place, status: choice(statuses, "Default all"), cursor: words("next_cursor of the page before", 1000), limit: whole("Rows, default 50", 1, limits.bindingsPage.most), all_scope },
    async (args) =>
      relay().bindings({ ...(args as Record<string, string>), session: args.session === undefined ? undefined : await named(args) }, args.cursor as string | undefined, args.limit as number | undefined),
  );
  add(
    "thread_report",
    "Post to the chat this session is attached to, by default the one whose message you are answering: a milestone, a report, a question, or a completion that is written when your work ends. The answer to a question comes back to you as a message.",
    "post progress to the chat, update the discord thread, ask the people in the chat, announce that it is done",
    ["kind", "text"],
    {
      binding_id,
      kind: choice(events, "milestone changes one progress message, the others are new messages"),
      text: words("What to post", limits.relayTextBytes),
      request_id: words("For a question a session without a terminal already waits for: request_id from thread_list"),
      request_kind: choice(requestKinds, "For a question: the form of its answer; confirm takes yes or no"),
      idempotency_key,
    },
    async (args) => {
      const event = args.kind as Event;
      const kind = args.request_kind as RequestKind | undefined;
      const own = event === "question" && args.request_id === undefined ? receiver.ask(kind ?? "question", key(args)) : undefined;
      const { origins, typed } = receiver.present();
      const reported = await answer(async () =>
        relay().report(
          principal(),
          {
            session: self(),
            binding_id: args.binding_id as string | undefined,
            ...(args.binding_id === undefined ? { origins, typed } : {}),
            event,
            text: args.text as string,
            request_id: (args.request_id as string | undefined) ?? own,
            request_kind: kind,
          },
          key(args),
        ),
      );
      if (reported.kind === "error") {
        if (own) receiver.forget(own);
      } else if (reported.armed) await receiver.promised(self());
      return reported;
    },
  );
  add(
    "thread_outbox",
    "Read the reports that wait to be posted to a chat. For the program that carries them.",
    "pending chat reports, collect what sessions posted",
    ["binding_id"],
    { binding_id, after_cursor: whole("Read after this row; default is the last acknowledged one", 0), limit: whole("Rows, default 100", 1, limits.outboxPage.most) },
    (args) => relay().outbox(args.binding_id as string, args.after_cursor as number | undefined, args.limit as number | undefined),
  );
  add(
    "thread_outbox_ack",
    "Mark reports up to a row as posted. For the program that carries them, after posting.",
    "acknowledge chat reports, confirm they were posted",
    ["binding_id", "cursor"],
    { binding_id, cursor: whole("Last row that was posted", 1), provider_message_id: words("Id of the posted message") },
    (args) => relay().ack(args.binding_id as string, args.cursor as number, args.provider_message_id as string | undefined),
  );
  add(
    "thread_answer",
    "Hand the answer somebody gave in the chat to the session that asked. For the program that carries it.",
    "chat user answered, resolve the question with the reply from the chat",
    ["binding_id", "reply_token", "answer"],
    { binding_id, reply_token: words("Token of the question in the outbox", 4000), answer: words("What was answered", limits.relayTextBytes) },
    (args) => relay().answer(args.binding_id as string, args.reply_token as string, args.answer as string),
  );
  return tools;
}
