// Who wrote a message with the role "user". Commands and skills of the program send such messages too, and a session
// file does not say which is which, so the origin is taken from the live input and joined to the message it became.
import type { Api } from "../contract.ts";
import { hostedStart } from "../core/hosted.ts";
import { isRecord } from "../core/private-files.ts";

/** "unknown": nothing proves that a person wrote it, as with every message of an earlier version. */
export type Origin = "person" | "agent" | "unknown";
export interface Sender {
  id: string;
}
export interface Attribution {
  origin: Origin;
  /** Who sent it from outside this session, when the text says so. */
  sender?: Sender;
  /** What the person typed, when the message holds more than that, such as the text of a skill. */
  typed?: string;
}
export type Attribute = (timestamp: unknown, text: string) => Attribution | undefined;

/** Other agents and schedules mark what they type into a session. */
const marker = /^\s*(?:<hc from=(?:"([^"]*)"|'([^']*)'|([^\s>]*))|<hc>|\[Scheduled prompt )/;
export function attributed(text: string, known: Attribution | undefined): Attribution {
  const { origin, typed } = known ?? { origin: "unknown" as const, typed: undefined };
  const marked = marker.exec(typed ?? text) ?? marker.exec(text);
  if (!marked) return { origin, ...(typed === undefined ? {} : { typed }) };
  const id = marked[1] ?? marked[2] ?? marked[3];
  return { origin: "agent", ...(id ? { sender: { id } } : {}) };
}

/** Only such a row can carry a rule, a complaint or a fact of the person. */
export const byPerson = (row: { kind: string; origin?: unknown; sender?: unknown }): boolean => row.kind === "user" && row.origin === "person" && row.sender === undefined;

/** The text of a message as the journal keeps it. */
export const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.flatMap((part: unknown) => (isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.trim() ? [part.text] : [])).join("\n")
      : "";

interface Waiting {
  text: string;
  origin: Origin;
}
/**
 * Takes the message off the list of inputs and says whose it is. The same text from two kinds of sender proves nothing
 * for either. A message that differs from every input was unfolded or added to on the way; it belongs to a person only
 * when one input alone can have become it, and then only the words that were typed count.
 */
export function claim(waiting: Waiting[], text: string): Attribution {
  const same = waiting.filter((input) => input.text === text);
  const [first] = same;
  if (first) {
    if (same.some(({ origin }) => origin !== first.origin)) for (const input of same) input.origin = "unknown";
    waiting.splice(waiting.indexOf(first), 1);
    return { origin: first.origin };
  }
  const may = waiting.filter((input) => input.origin !== "person" || input.text.startsWith("/") || (input.text.trim() !== "" && text.startsWith(input.text)));
  const [only] = may;
  if (may.length !== 1 || only?.origin !== "person") return { origin: "unknown" };
  waiting.splice(waiting.indexOf(only), 1);
  return { origin: "person", typed: only.text };
}

/** Follows the input of this session. The engine reports a message before it writes it to the session file. */
export function observeOrigins(api: Api): Attribute {
  // What another program started is driven by that program.
  const hosted = hostedStart() !== undefined;
  const known = new Map<string, Attribution>();
  let waiting: Waiting[] = [];
  const key = (timestamp: unknown, text: string) => `${String(timestamp)}\0${text}`;
  api.on("session_start", () => {
    waiting = [];
    known.clear();
  });
  api.on("input", ({ source, text }, context) => {
    const person = (source === "interactive" || source === "rpc") && context.ui.hasUI && !hosted;
    waiting.push({ text, origin: source === "extension" ? "agent" : person ? "person" : "unknown" });
  });
  api.on("message_end", ({ message }) => {
    if (message.role !== "user") return;
    const text = textOf(message.content);
    known.set(key(message.timestamp, text), claim(waiting, text));
  });
  // An input that became no message by now never will: something handled it, or it went back to the editor.
  api.on("agent_settled", () => void (waiting = []));
  return (timestamp, text) => known.get(key(timestamp, text));
}
