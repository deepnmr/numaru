// nmr thread: the same operations from a shell, a script or a program that connects a chat.
// Exit codes: 0 done, 1 refused (see error.code), 2 wrong usage, 3 no session answered where one was needed, 4 not possible
// on this system, 5 an error of numaru itself, 124 a wait or a follow ran out of time, 130 one was stopped with Ctrl-C.
import { userInfo } from "node:os";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import type { ThreadAuthor, ThreadOutcome } from "../services.ts";
import { forTerminal, lineForTerminal } from "../core/terminal-text.ts";
import { createClient } from "./client.ts";
import type { Shown } from "./follow.ts";
import { openStore } from "./db.ts";
import { fail } from "./errors.ts";
import type { NotWoken } from "./messages.ts";

const usage = `Usage:
  nmr thread list [--query <text>] [--state <a,b>] [--children-of <session>] [--limit <n>] [--all-scope]
  nmr thread send <session> <text> [--mode auto|steer|follow_up] [--expected-turn <n>] [--collapse-key <key>]
  nmr thread send --binding <id> [<session>] <text> [--mode auto|follow_up] [--author-id <id> --author-name <name> [--author-user-id <id>]]
  nmr thread read <session> [--max-bytes <n>] [--limit <n>] [--cursor <c> | --from-start] [--wait-ms <n>]
  nmr thread read <session> --delivery <id>
  nmr thread follow <session> [--until-closed] [--wait-ms <n>]     what it writes and does, until its turn ends
  nmr thread interrupt <session> [--turn <id>]
  nmr thread close <session> [--force | --graceful [--wait-ms <n>]]
  nmr thread retract <session> <delivery_id>
  nmr thread archive <session> [--undo]
  nmr thread bind <session> --platform <p> --account <id> --chat <id> [--thread <id>] [--root-message <id>] [--progress-message <id>]
                  [--direction in|out|both] [--inbound-mode auto|follow_up] [--events <a,b>] [--policy <id>] [--ttl <seconds>|none]
  nmr thread unbind <binding> --revision <n>
  nmr thread rebind <binding> <session> --revision <n>
  nmr thread bindings [--session <s>] [--platform <p>] [--account <id>] [--chat <id>] [--thread <id>] [--status <s>] [--cursor <c>] [--limit <n>]
  nmr thread report <session> <milestone|report|question|completion> <text> [--binding <id>] [--request-id <id>] [--request-kind <kind>]
  nmr thread answer --binding <id> --token <reply token> <text> [--author-id <id> --author-name <name> [--author-user-id <id>]]
  nmr thread answer <session> <request_id> <text>     a question about permission only at a terminal, where you confirm it
  nmr thread outbox <binding> [--after <cursor>] [--limit <n>] [--ack]
  nmr thread ack <binding> <cursor> [--provider-message-id <id>]
Every command takes --json. Commands that name a session take --all-scope; those that change something take --idempotency-key <key>.`;

class Usage extends Error {}
type Values = Record<string, string | boolean | undefined>;
const text = { type: "string" } as const;
const flag = { type: "boolean" } as const;
const named = { "all-scope": flag };
const keyed = { "idempotency-key": text };
const author = { "author-id": text, "author-name": text, "author-user-id": text };
const place = { platform: text, account: text, chat: text, thread: text };
const commands: Record<string, { options: ParseArgsOptionsConfig; words: [number, number]; needs?: string[] }> = {
  list: { options: { ...named, query: text, state: text, limit: text, "children-of": text }, words: [0, 0] },
  send: { options: { ...named, ...keyed, ...author, mode: text, "expected-turn": text, binding: text, "collapse-key": text }, words: [1, 2] },
  interrupt: { options: { ...named, ...keyed, turn: text }, words: [1, 1] },
  close: { options: { ...named, ...keyed, force: flag, graceful: flag, "wait-ms": text }, words: [1, 1] },
  retract: { options: { ...named }, words: [2, 2] },
  archive: { options: { ...named, undo: flag }, words: [1, 1] },
  follow: { options: { ...named, "until-closed": flag, "wait-ms": text }, words: [1, 1] },
  read: { options: { ...named, "max-bytes": text, cursor: text, limit: text, "from-start": flag, "wait-ms": text, delivery: text }, words: [1, 1] },
  bind: {
    options: { ...named, ...keyed, ...place, "root-message": text, "progress-message": text, direction: text, "inbound-mode": text, events: text, policy: text, ttl: text },
    words: [1, 1],
    needs: ["platform", "account", "chat"],
  },
  unbind: { options: { ...keyed, revision: text }, words: [1, 1], needs: ["revision"] },
  rebind: { options: { ...named, ...keyed, revision: text }, words: [2, 2], needs: ["revision"] },
  bindings: { options: { ...named, ...place, session: text, status: text, cursor: text, limit: text }, words: [0, 0] },
  report: { options: { ...named, ...keyed, binding: text, "request-id": text, "request-kind": text }, words: [3, 3] },
  answer: { options: { ...named, ...author, binding: text, token: text }, words: [1, 3] },
  outbox: { options: { after: text, limit: text, ack: flag }, words: [1, 1] },
  ack: { options: { "provider-message-id": text }, words: [2, 2] },
};

function numberOf(name: string, value: string | boolean | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{1,15}$/.test(value)) throw new Usage(`${name} must be a whole number.`);
  return Number(value);
}
function positive(name: string, value: string | boolean | undefined): number | undefined {
  const found = numberOf(name, value);
  if (found === 0) throw new Usage(`${name} must be at least 1.`);
  return found;
}
function pick(name: string, value: string | boolean | undefined, allowed: readonly string[]): string | undefined {
  if (value !== undefined && !allowed.includes(String(value))) throw new Usage(`${name} must be one of: ${allowed.join(", ")}.`);
  return value as string | undefined;
}
function authorOf(values: Values): ThreadAuthor | undefined {
  const { "author-id": id, "author-name": display, "author-user-id": user } = values as Record<string, string | undefined>;
  if (id === undefined && display === undefined && user === undefined) return undefined;
  if (id === undefined || display === undefined) throw new Usage("--author-id and --author-name belong together.");
  return { platform_user_id: id, display, ...(user === undefined ? {} : { user_id: user }) };
}
/** Leaves out what was not given, so that defaults apply. */
const given = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

/** Shows a followed session as it goes: its text as it is written, everything else on lines of its own. */
export function printer(json: boolean, write: (text: string) => void = (text) => void process.stdout.write(text)) {
  let column = 0;
  const line = (said: string) => {
    write(`${column > 0 ? "\n" : ""}${said}\n`);
    column = 0;
  };
  const asks = (questions: { request_id: string; kind: string; title: string; permission?: true }[]) =>
    questions.forEach((question) => line(`[asks] ${lineForTerminal(question.request_id)} (${question.kind}${question.permission ? ", about permission" : ""}): ${lineForTerminal(question.title.split("\n", 1)[0]!)}`));
  const said = { start: "following", restart: "started again", taken_over: "taken over by another process" };
  return {
    show(event: Shown): void {
      if (json) return write(`${JSON.stringify(event)}\n`);
      switch (event.event) {
        case "state":
          line(`[${said[event.cause]}] ${lineForTerminal(event.name ?? event.thread_id)} (${event.thread_id}): ${event.phase}, turn ${event.turn_id}`);
          return asks(event.waiting);
        case "text": {
          const shown = forTerminal(event.delta);
          write(shown);
          const end = shown.lastIndexOf("\n");
          column = end < 0 ? column + shown.length : shown.length - end - 1;
          return;
        }
        case "tool_start":
          return line(`[tool] ${lineForTerminal(event.name)} ${lineForTerminal(event.args)}`);
        case "tool_end":
          return line(`[tool] ${lineForTerminal(event.name)} ${event.is_error ? "failed" : "done"}`);
        case "waiting":
          if (event.questions.length > 0) return asks(event.questions);
          return line(event.open > 0 ? `[asks] ${event.open} question(s) at its terminal` : "[no question waits]");
        case "turn_start":
          return line(`[turn ${event.turn_id}]`);
        case "turn_end":
          return line(`[turn ${event.turn_id} ${event.outcome}]`);
        case "overflow":
          return line(`[${event.dropped} events missed: this reader was too slow]`);
        case "closed":
          return line(`[closed: ${lineForTerminal(event.reason)}]`);
      }
    },
    /** Ends a line of text that is still open. */
    end(): void {
      if (column > 0) write("\n");
      column = 0;
    },
  };
}

function prepare(args: string[]): (threads: ReturnType<typeof createClient>, signal: AbortSignal) => Promise<ThreadOutcome<object>> {
  const [name = "", ...rest] = args;
  const command = commands[name];
  if (!command) throw new Usage(name ? `Unknown command: ${name}` : "Name a command.");
  let parsed: { values: Values; positionals: string[] };
  try {
    parsed = parseArgs({ args: rest, options: { json: flag, ...command.options }, allowPositionals: true }) as typeof parsed;
  } catch (error) {
    throw new Usage(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals: words } = parsed;
  if (words.length < command.words[0] || words.length > command.words[1]) throw new Usage(`Wrong number of arguments for ${name}.`);
  for (const need of command.needs ?? []) if (values[need] === undefined) throw new Usage(`${name} needs --${need}.`);
  const value = values as Record<string, string | undefined>;
  const all_scope = values["all-scope"] === true;
  const idempotency_key = value["idempotency-key"];
  const chat = { platform: value.platform, account_id: value.account, chat_id: value.chat, thread_id: value.thread };
  const revision = () => numberOf("--revision", value.revision)!;
  switch (name) {
    case "list": {
      const limit = positive("--limit", value.limit);
      return (threads) => threads.list(given({ all_scope, query: value.query, state: value.state?.split(",").map((word) => word.trim()), limit, children_of: value["children-of"] }));
    }
    case "read": {
      const options = given({
        max_bytes: positive("--max-bytes", value["max-bytes"]),
        cursor: value.cursor,
        limit: positive("--limit", value.limit),
        from_start: values["from-start"] === true ? true : undefined,
        wait_ms: numberOf("--wait-ms", value["wait-ms"]),
        delivery_id: value.delivery,
      });
      return (threads, signal) => threads.read({ thread: words[0]!, all_scope, ...options }, signal);
    }
    case "follow": {
      const wait_ms = positive("--wait-ms", value["wait-ms"]);
      const print = printer(values.json === true);
      return async (threads, signal) => {
        const result = await threads.follow(given({ thread: words[0]!, all_scope, until_closed: values["until-closed"] === true ? true : undefined, wait_ms }), print.show, signal);
        print.end();
        return result;
      };
    }
    case "send": {
      const bound = value.binding !== undefined;
      const body = words.at(-1)!;
      const who = authorOf(values);
      const mode = pick("--mode", value.mode, bound ? ["auto", "follow_up"] : ["auto", "steer", "follow_up"]) as "auto" | undefined;
      if (body.trim() === "") throw new Usage("The text is empty.");
      if (bound ? value["expected-turn"] !== undefined : words.length < 2) throw new Usage(bound ? "A message through a binding never steers." : "send needs a session and a text.");
      if (!bound && who) throw new Usage("--author-* needs --binding.");
      if (bound && value["collapse-key"] !== undefined) throw new Usage("A message through a binding has no --collapse-key.");
      const turn = numberOf("--expected-turn", value["expected-turn"]);
      return (threads) =>
        threads.send(
          given({
            thread: words.length > 1 ? words[0] : undefined,
            text: body,
            mode,
            expected_turn_id: turn === undefined ? undefined : String(turn),
            binding_id: value.binding,
            author: who,
            all_scope,
            idempotency_key,
            collapse_key: value["collapse-key"],
          }),
        );
    }
    case "interrupt":
      return (threads) => threads.interrupt(given({ thread: words[0]!, turn_id: value.turn, all_scope, idempotency_key }));
    case "close": {
      if (values.force === true && values.graceful === true) throw new Usage("Close with --force or with --graceful, not both.");
      if (value["wait-ms"] !== undefined && values.graceful !== true) throw new Usage("--wait-ms belongs to --graceful.");
      const wait_ms = positive("--wait-ms", value["wait-ms"]);
      return (threads) => threads.close(given({ thread: words[0]!, force: values.force === true ? true : undefined, graceful: values.graceful === true ? true : undefined, wait_ms, all_scope, idempotency_key }));
    }
    case "retract":
      return (threads) => threads.retract({ thread: words[0]!, delivery_id: words[1]!, all_scope });
    case "archive":
      return (threads) => threads.archive({ thread: words[0]!, archived: values.undo !== true, all_scope });
    case "bind": {
      const way = pick("--direction", value.direction, ["in", "out", "both"]) ?? "both";
      return (threads) =>
        threads.bind(
          given({
            ...chat,
            platform: value.platform!,
            account_id: value.account!,
            chat_id: value.chat!,
            session: words[0]!,
            root_message_id: value["root-message"],
            progress_message_id: value["progress-message"],
            direction: { inbound: way !== "out", outbound: way !== "in" },
            inbound_mode: value["inbound-mode"],
            outbound_events: value.events?.split(",").map((event) => event.trim()),
            policy_id: value.policy,
            ttl_seconds: value.ttl === "none" ? null : numberOf("--ttl", value.ttl),
            all_scope,
            idempotency_key,
          }),
        );
    }
    case "unbind": {
      const expected_revision = revision();
      return (threads) => threads.unbind(given({ binding_id: words[0]!, expected_revision, idempotency_key }));
    }
    case "rebind": {
      const expected_revision = revision();
      return (threads) => threads.rebind(given({ binding_id: words[0]!, session: words[1]!, expected_revision, all_scope, idempotency_key }));
    }
    case "bindings": {
      const limit = numberOf("--limit", value.limit);
      return (threads) => threads.bindings(given({ ...chat, session: value.session, status: value.status, cursor: value.cursor, limit, all_scope }));
    }
    case "report":
      return (threads) =>
        threads.report(given({ session: words[0]!, kind: words[1]!, text: words[2]!, binding_id: value.binding, request_id: value["request-id"], request_kind: value["request-kind"], all_scope, idempotency_key }));
    case "answer": {
      if (value.binding === undefined && value.token === undefined) {
        if (words.length !== 3 || authorOf(values)) throw new Usage("answer needs a session, a request_id and a text, or --binding and --token.");
        const [session, request_id, said] = words as [string, string, string];
        return async (threads) => {
          const asked = await threads.answerQuestion({ session, request_id, answer: said, all_scope });
          if (asked.kind === "ok" || asked.error.code !== "sender_not_allowed" || asked.error.details?.title === undefined) return asked;
          if (!(await personConfirms(String(asked.error.details.title), said))) return asked;
          return threads.answerQuestion({ session, request_id, answer: said, all_scope, person: true });
        };
      }
      if (value.binding === undefined || value.token === undefined || words.length !== 1) throw new Usage("answer --binding needs --token and one text.");
      const who = authorOf(values);
      return (threads) => threads.answer(given({ binding_id: value.binding!, reply_token: value.token!, answer: words[0]!, author: who }));
    }
    case "outbox": {
      const after_cursor = numberOf("--after", value.after);
      const limit = numberOf("--limit", value.limit);
      return async (threads) => {
        const read = await threads.outbox(given({ binding_id: words[0]!, after_cursor, limit }));
        if (read.kind === "error" || values.ack !== true || read.rows.length === 0) return read;
        const acked = await threads.ack({ binding_id: words[0]!, cursor: read.next_cursor });
        return acked.kind === "error" ? acked : { ...read, acked: true };
      };
    }
    default: {
      const cursor = numberOf("The cursor", words[1])!;
      return (threads) => threads.ack(given({ binding_id: words[0]!, cursor, provider_message_id: value["provider-message-id"] }));
    }
  }
}

interface Terminal {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: NodeJS.WritableStream & { isTTY?: boolean };
}
/**
 * Asks the person at this terminal to confirm an answer to a question about permission. A program without a terminal is
 * never asked, so that an agent cannot approve by piping a yes into this command.
 */
export async function personConfirms(title: string, said: string, terminal: Terminal = { input: process.stdin, output: process.stdout }): Promise<boolean> {
  const { input, output } = terminal;
  if (input.isTTY !== true || output.isTTY !== true) return false;
  output.write(`${forTerminal(title)}\nThis question decides what the session may do. Answer it with ${JSON.stringify(forTerminal(said))}? Type yes to confirm: `);
  const reading = createInterface({ input, terminal: false });
  const line = await new Promise<string | undefined>((done) => {
    reading.once("line", done);
    reading.once("close", () => done(undefined));
  });
  reading.close();
  return line?.trim().toLowerCase() === "yes";
}

function show(name: string, result: Record<string, unknown>): string {
  const rows = (key: string) => result[key] as Record<string, unknown>[];
  if (name === "list") {
    const lines = rows("threads").flatMap((row) => [
      [row.thread_id, row.state ?? "closed", row.name ?? "-", row.cwd, row.error_note].filter(Boolean).map((field) => lineForTerminal(String(field))).join("  "),
      ...((row.waiting ?? []) as { request_id: string; kind: string; title: string; permission?: true }[]).map(
        (question) => `  asks ${lineForTerminal(question.request_id)} (${question.kind}${question.permission ? ", about permission" : ""}): ${lineForTerminal(question.title.split("\n", 1)[0]!)}`,
      ),
    ]);
    return [...lines, ...(result.rows_omitted ? [`(${String(result.rows_omitted)} more)`] : [])].join("\n") || "No open sessions here.";
  }
  if (name === "follow") {
    const ends: Record<string, string> = {
      turn_ended: `The turn ${String(result.turn_id ?? "")} ended: ${String(result.outcome ?? "")}.`,
      closed: "The session closed.",
      timeout: "The time ran out; the session goes on.",
      cancelled: "Stopped following; the session goes on.",
    };
    return `${ends[String(result.end)] ?? String(result.end)}${result.dropped ? ` ${String(result.dropped)} events were missed.` : ""}`;
  }
  if (name === "read" && result.delivery) return JSON.stringify(result.delivery, null, 2);
  if (name === "read") return rows("items").map((item) => `${String(item.role)}: ${String(item.content)}`).join("\n\n");
  if (name === "send") {
    const delivery = result.delivery as { kind: string };
    const said: Record<string, string> = { started: "The session has started on it.", steered: "It has entered the running turn.", queued: "It waits until the session can take it.", queued_offline: "The session is closed and gets it at its next start." };
    const failed = result.not_woken as NotWoken | undefined;
    const why = failed && (failed.reason === "folder_missing" ? `its folder ${lineForTerminal(failed.path)} is missing` : lineForTerminal(failed.message));
    return `${said[delivery.kind] ?? delivery.kind}${why ? ` It could not be started now: ${why}.` : ""} (${String(result.delivery_id)})`;
  }
  if (name === "bindings") return rows("bindings").map((row) => [row.binding_id, `r${String(row.revision)}`, row.status, row.platform, row.chat_id, row.thread_id, row.session_durable_id].join("  ")).join("\n") || "No bindings.";
  if (name === "outbox") return rows("rows").map((row) => `${String(row.cursor)}  ${String(row.event)}  ${String(row.text)}`).join("\n") || "Nothing waits.";
  const { kind: _kind, ...rest } = result;
  return JSON.stringify(rest, null, 2);
}

function exitCode(result: ThreadOutcome<object>): number {
  if (result.kind === "error") return result.error.code === "host_unavailable" ? 3 : result.error.code === "internal_error" ? 5 : 1;
  const outcome = (result as { wait?: { outcome: string } }).wait?.outcome ?? (result as { end?: string }).end;
  return outcome === "timeout" ? 124 : outcome === "cancelled" ? 130 : 0;
}

export async function main(args: string[], root: string): Promise<void> {
  const json = args.includes("--json");
  const finish = (result: ThreadOutcome<object>, code: number) => {
    if (json) console.log(JSON.stringify(args[0] === "list" && result.kind === "ok" ? (result as unknown as { threads: unknown }).threads : result));
    else if (result.kind === "error") console.error(forTerminal(`${result.error.code}: ${result.error.message}\n${result.error.next_action}`));
    else console.log(forTerminal(show(args[0]!, result as Record<string, unknown> & { kind: "ok" })));
    process.exitCode = code;
  };
  if (args.length === 0 || args[0] === "help" || args.includes("--help")) return console.log(usage);
  let run: ReturnType<typeof prepare>;
  try {
    run = prepare(args);
  } catch (error) {
    if (!(error instanceof Usage)) throw error;
    if (!json) console.error(usage);
    return finish(fail("invalid_arguments", error.message), 2);
  }
  if (process.platform === "win32") return finish(fail("unsupported", "Sessions cannot reach each other on Windows yet."), 4);
  const agentDir = join(root, "agent");
  const store = openStore(agentDir);
  // Ctrl-C ends a wait with its answer so far instead of ending the program without one.
  const stop = new AbortController();
  const interrupted = () => stop.abort();
  const waits = (args[0] === "read" && args.includes("--wait-ms")) || args[0] === "follow";
  if (waits) process.once("SIGINT", interrupted);
  try {
    const result = await run(createClient({ agentDir, cwd: () => process.cwd(), uid: process.getuid?.() ?? 0, user: userInfo().username, store }), stop.signal);
    finish(result, exitCode(result));
  } finally {
    process.off("SIGINT", interrupted);
    store.close();
  }
}
