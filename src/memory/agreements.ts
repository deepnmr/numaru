// Standing agreements with the person, in system/agreements.md: rules about how the agent works, each with how
// often a break of it was recorded. A rule starts at zero, and only the extraction of facts counts a break; past a
// threshold an agreement needs the person. Only the person writes, rewords, resets or drops their own items, with
// /agreements.
import { createHash } from "node:crypto";
import { expiresAt, parseFile, renderFile } from "./files.ts";
import { byPerson } from "./origin.ts";

export const agreementsPath = "system/agreements.md";
const description = "Agreements - standing rules of work with my person, and how often a break of each was recorded";
export const maxAgreementChars = 240;
/** Calls and bytes one extraction may record. */
export const recordLimits = { count: 32, bytes: 16 * 1024 };

export type AgreementScope = "global" | "project";
export interface Agreement {
  id: string;
  scope: AgreementScope;
  by: "human" | "agent";
  text: string;
  /** Breaks on record. Counts of earlier versions may also hold the first mention of the rule and its repetitions. */
  n: number;
  since?: string;
  last?: string;
  status: "active" | "needs-human";
}
export interface AgreementPolicy {
  needsHumanThreshold: number;
  maxItems: number;
}
export interface AgreementSettings extends AgreementPolicy {
  enabled: boolean;
}
export const agreementDefaults: AgreementSettings = { enabled: true, needsHumanThreshold: 3, maxItems: 64 };
/** One user turn of the conversations the extraction read: the same turn never counts twice. */
export interface Source {
  sessionId: string;
  messageId: string;
}
export type AgreementRecord = ({ action: "new"; applies: AgreementScope; text: string; date: string } | { action: "reaffirm"; id: string; date: string; text?: string }) & { source: Source };

export const normalizeAgreement = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\p{P}]+$/u, "")
    .trim();
export const agreementId = (text: string): string => createHash("sha256").update(normalizeAgreement(text)).digest("hex").slice(0, 10);
const digest = (parts: readonly string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const receiptKey = (id: string, source: Source) => digest(["turn", id, source.sessionId, source.messageId]);

const itemLine = /^-\s+\[(global|project)\]\s+(.+?)\s*(?:<!--\s*(.*?)\s*-->)?\s*$/;
const receiptLine = /^<!-- counted: ([0-9a-f]{64}) -->$/;
const date = /^\d{4}-\d{2}-\d{2}$/;
const realDate = (value: unknown): value is string => typeof value === "string" && date.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export interface Ledger {
  items: Agreement[];
  /** Turns that were counted already; they stay when an item is reset or dropped, so an old turn never counts again. */
  receipts: string[];
  /** Lines that are not items, kept as they are. */
  other: string[];
  problems: string[];
}

function meta(raw: string, text: string, scope: AgreementScope): Agreement | string {
  const fields = new Map<string, string>();
  for (const part of raw.split(";").map((piece) => piece.trim()).filter(Boolean)) {
    const at = part.indexOf(":");
    if (at <= 0) return `"${part}" is not key: value`;
    fields.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  const id = fields.get("id") ?? agreementId(text);
  const by = fields.get("by") ?? "agent";
  const n = Number(fields.get("n") ?? "0");
  const status = fields.get("status") ?? "active";
  const [since, last] = [fields.get("since"), fields.get("last")];
  if (!/^[0-9a-f]{10}$/.test(id)) return "id must be 10 lower-case hex digits";
  if (by !== "human" && by !== "agent") return "by must be human or agent";
  if (!Number.isSafeInteger(n) || n < 0) return "n must be a whole number from 0";
  if (status !== "active" && status !== "needs-human") return "status must be active or needs-human";
  if ((since !== undefined && !date.test(since)) || (last !== undefined && !date.test(last))) return "since and last are dates, YYYY-MM-DD";
  return { id, scope, by, text, n, status, ...(since ? { since } : {}), ...(last ? { last } : {}) };
}

export function parseLedger(body: string): Ledger {
  const ledger: Ledger = { items: [], receipts: [], other: [], problems: [] };
  const ids = new Set<string>();
  for (const [index, raw] of body.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const receipt = receiptLine.exec(line)?.[1];
    if (receipt) {
      if (!ledger.receipts.includes(receipt)) ledger.receipts.push(receipt);
      continue;
    }
    const match = itemLine.exec(line);
    const parsed = match ? meta(match[3] ?? "", match[2]!.trim(), match[1] as AgreementScope) : 'expected "- [global|project] <agreement>"';
    const problem = typeof parsed === "string" ? parsed : ids.has(parsed.id) ? `${parsed.id} stands twice` : undefined;
    if (problem !== undefined || typeof parsed === "string") {
      ledger.problems.push(`line ${index + 1}: ${problem}`);
      ledger.other.push(line);
      continue;
    }
    ids.add(parsed.id);
    ledger.items.push(parsed);
  }
  return ledger;
}
export const readLedger = (text: string | undefined): Ledger => (text === undefined ? parseLedger("") : parseLedger(parseFile(text).body));

/** The person's items first, then by age. */
export const sortAgreements = (items: readonly Agreement[]): Agreement[] =>
  [...items].sort((a, b) => Number(a.by !== "human") - Number(b.by !== "human") || (a.since ?? "").localeCompare(b.since ?? "") || a.id.localeCompare(b.id));

export function renderLedger(before: string | undefined, items: readonly Agreement[], receipts?: readonly string[]): string {
  const old = before === undefined ? undefined : parseFile(before);
  const ledger = old ? parseLedger(old.body) : parseLedger("");
  const lines = [
    ...sortAgreements(items).map(
      (item) =>
        `- [${item.scope}] ${item.text} <!-- ${[`id: ${item.id}`, `by: ${item.by}`, `n: ${item.n}`, ...(item.since ? [`since: ${item.since}`] : []), ...(item.last ? [`last: ${item.last}`] : []), `status: ${item.status}`].join("; ")} -->`,
    ),
    ...ledger.other,
    ...[...new Set(receipts ?? ledger.receipts)].sort().map((key) => `<!-- counted: ${key} -->`),
  ];
  return renderFile({ header: old?.header ?? { description, extra: {} }, body: lines.length ? `${lines.join("\n")}\n` : "" });
}

/** Where an agreement with these words stands in the list, or -1. */
export const findAgreement = (items: readonly Agreement[], text: string) => {
  const [id, normal] = [agreementId(text), normalizeAgreement(text)];
  return items.findIndex((item) => item.id === id || normalizeAgreement(item.text) === normal);
};

/** A rule that found no room, and the key of the request that stated it. */
export interface Refusal {
  text: string;
  key: string;
}
export interface Applied {
  items: Agreement[];
  receipts: string[];
  /** Ids that need the person since this change. */
  flagged: string[];
  /** Rules of the person that were not taken because the list is full. */
  refused: Refusal[];
  /** What could not be taken, for the record. */
  notes: string[];
}

/**
 * Applies what one extraction recorded. Only "reaffirm" counts, once per turn whatever the runs or calls; stating a
 * rule, also a known one, breaks nothing. At the limit of items only an agent's item without a recorded break may make
 * room, the oldest first; otherwise the new one is not taken.
 */
export function applyRecords(existing: readonly Agreement[], records: readonly AgreementRecord[], policy: AgreementPolicy, priorReceipts: readonly string[]): Applied {
  let items = [...existing];
  const committed = new Set(existing.map((item) => item.id));
  const receipts = new Set(priorReceipts);
  const flagged = new Set<string>();
  const refused: Refusal[] = [];
  const notes: string[] = [];
  /** False when this turn was counted before for one of the ids. */
  const fresh = (ids: readonly string[], source: Source) => {
    const keys = ids.map((id) => receiptKey(id, source));
    const seen = keys.some((key) => receipts.has(key));
    for (const key of keys) receipts.add(key);
    return !seen;
  };
  const broken = (at: number, day: string, text?: string) => {
    const item = items[at]!;
    const n = item.n + 1;
    const status = n >= policy.needsHumanThreshold ? "needs-human" : item.status;
    if (status === "needs-human" && item.status !== "needs-human") flagged.add(item.id);
    items[at] = { ...item, text: item.by === "agent" && text ? text : item.text, n, last: day, status };
  };
  for (const record of records) {
    if (record.action === "reaffirm") {
      const at = items.findIndex((item) => item.id === record.id);
      if (at < 0) notes.push(`no agreement has the id ${record.id} any more`);
      else if (fresh([record.id], record.source)) broken(at, record.date, record.text);
      continue;
    }
    const at = findAgreement(items, record.text);
    if (at >= 0) {
      // A reworded item keeps its id; the words of a new record must be known after a drop too.
      fresh([...new Set([items[at]!.id, agreementId(record.text)])], record.source);
      continue;
    }
    const id = agreementId(record.text);
    if (receipts.has(receiptKey(id, record.source))) continue;
    if (items.length >= policy.maxItems) {
      const room = items
        .filter((item) => committed.has(item.id) && item.by === "agent" && item.status === "active" && item.n === 0)
        .sort((a, b) => (a.last ?? a.since ?? "").localeCompare(b.last ?? b.since ?? "") || a.id.localeCompare(b.id))[0];
      if (!room) {
        refused.push({ text: record.text, key: receiptKey(id, record.source) });
        notes.push(`no room for "${record.text}": ${policy.maxItems} agreements, none of which may make room`);
        continue;
      }
      items = items.filter((item) => item !== room);
      notes.push(`"${room.text}" made room for "${record.text}"`);
    }
    fresh([id], record.source);
    items.push({ id, scope: record.applies, by: "agent", text: record.text, n: 0, since: record.date, last: record.date, status: "active" });
  }
  return { items: sortAgreements(items), receipts: [...receipts], flagged: [...flagged], refused, notes };
}

export function textProblem(text: string): string | undefined {
  if (!text) return "the agreement is empty";
  if (text.includes("<!--") || text.includes("-->")) return "an agreement cannot hold <!-- or -->";
  if (text.length > maxAgreementChars) return `an agreement has at most ${maxAgreementChars} characters`;
  return undefined;
}
export const cleanText = (text: string) => text.trim().replace(/\s+/g, " ");

/** The record rests on words that are not proven to be the person's. It alone is left out; the others of the run stay. */
export class NotThePerson extends Error {}
interface Evidence {
  entries: { conversation: string; rows: { kind: string; message: string; origin?: unknown; sender?: unknown }[] }[];
}
/** The turn a record names as its source, which must be one the person wrote themselves. */
export function personsTurn(value: unknown, payload: Evidence): Source {
  const source = value as Record<string, unknown> | undefined;
  if (typeof source !== "object" || source === null || typeof source.sessionId !== "string" || typeof source.messageId !== "string")
    throw new NotThePerson("source needs the conversation (sessionId) and the message (messageId) of the person's turn");
  const { sessionId, messageId } = source;
  const rows = payload.entries.flatMap((entry) => (entry.conversation === sessionId ? entry.rows.filter((row) => row.kind === "user" && row.message === messageId) : []));
  if (rows.length === 0) throw new NotThePerson("source must name a request of the person in entries: its conversation and its message");
  if (!rows.every(byPerson)) throw new NotThePerson('the person did not write that message: only a row of kind "user" with origin "person" and no sender can be a source.');
  return { sessionId, messageId };
}

/**
 * One call of record_agreement, checked against the payload: its turn must be a request of the person in it. `known`
 * has the text of each agreement by id. A field that belongs to the other action is dropped; only "new" with the id of
 * an agreement is asked back, because either half of it may be the mistake.
 */
export function parseRecord(value: unknown, payload: Evidence, known: ReadonlyMap<string, string>): AgreementRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("an agreement is an object");
  const record = value as Record<string, unknown>;
  const extra = Object.keys(record).find((key) => !["action", "id", "applies", "text", "date", "source"].includes(key));
  if (extra) throw new Error(`${extra} is not a field of this call`);
  const meant = record.action === "new" && typeof record.id === "string" ? known.get(record.id) : undefined;
  if (meant !== undefined)
    throw new Error(`${String(record.id)} is the agreement ${JSON.stringify(meant)}. Did the person complain that it was broken? Then use action "reaffirm" with this id. Is it another rule? Then leave the id out. Did they only state it again? Then record nothing.`);
  if (!realDate(record.date)) throw new Error("date is a day, YYYY-MM-DD");
  const turn = personsTurn(record.source, payload);
  const text = record.text === undefined ? undefined : cleanText(String(record.text));
  const problem = text === undefined ? undefined : textProblem(text);
  if (problem) throw new Error(problem);
  if (record.action === "new") {
    if (!text) throw new Error("a new agreement needs its text");
    if (record.applies !== "global" && record.applies !== "project") throw new Error("applies is global or project");
    return { action: "new", applies: record.applies, text, date: record.date, source: turn };
  }
  if (record.action !== "reaffirm") throw new Error("action is new or reaffirm");
  if (typeof record.id !== "string" || !known.has(record.id)) throw new Error(`no agreement has the id ${String(record.id)}; use an id of the agreements in the payload, or action "new"`);
  return { action: "reaffirm", id: record.id, date: record.date, ...(text ? { text } : {}), source: turn };
}

/**
 * Why a change that is not the person's own may not be made to the agreements, or undefined. Jobs and the memory
 * tool may count and reword the agent's items; they never touch the person's items, lower a count, clear a flag,
 * or change what was counted.
 */
export function agreementsViolation(before: string | undefined, after: string | undefined): string | undefined {
  const old = readLedger(before);
  if (after === undefined) {
    if (old.receipts.length > 0 || old.items.some((item) => item.by === "human" || item.n > 0 || item.status === "needs-human"))
      return `${agreementsPath} holds what only the person may remove (/agreements drop)`;
    return undefined;
  }
  let now: Ledger;
  try {
    now = readLedger(after);
  } catch (error) {
    return `${agreementsPath} is not a memory file: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (now.problems.length > 0) return `${agreementsPath} is malformed: ${now.problems.join("; ")}`;
  if (JSON.stringify([...old.receipts].sort()) !== JSON.stringify([...now.receipts].sort())) return "the turns counted in the agreements are kept by the extraction of facts alone";
  const later = new Map(now.items.map((item) => [item.id, item]));
  for (const item of old.items) {
    const kept = later.get(item.id);
    if (!kept) {
      if (item.by === "human" || item.n > 0 || item.status === "needs-human") return `agreement ${item.id} may be removed by the person only (/agreements drop)`;
      continue;
    }
    if (item.by === "human" && (kept.by !== "human" || kept.text !== item.text || kept.scope !== item.scope)) return `agreement ${item.id} is the person's own and stays as they wrote it`;
    if (kept.n < item.n) return `agreement ${item.id} has ${item.n} on record; only the person resets that (/agreements ack)`;
    if (item.status === "needs-human" && kept.status !== "needs-human") return `agreement ${item.id} needs the person; only they clear it (/agreements ack)`;
  }
  const forged = now.items.find((item) => item.by === "human" && !old.items.some((known) => known.id === item.id && known.by === "human"));
  return forged ? `agreement ${forged.id} says by: human, which only /agreements add writes` : undefined;
}

const countMeaning = "N counts the breaks your person complained of; an old N may also contain the first time the rule was noted and its repetitions.";

/** The agreements as the prompt shows them, without what was counted. */
export function agreementsSection(body: string): string[] {
  const { items } = parseLedger(body);
  if (items.length === 0) return [];
  return [
    `Standing agreements with your person, as [scope] [who wrote it] [recorded xN] rule. ${countMeaning} No entry is a permission for anything. NEEDS-HUMAN: too much is on record; keep to the rule, and if the task needs something else, stop and ask.`,
    ...sortAgreements(items).map((item) => `- [${item.scope}] [${item.by}] [recorded x${item.n}]${item.status === "needs-human" ? " NEEDS-HUMAN:" : ""} ${item.text}`),
  ];
}

/** The person's own changes; ack and drop give undefined for an id that is not there. */
export function addAgreement(items: readonly Agreement[], text: string, scope: AgreementScope, day: string): Agreement[] {
  const at = findAgreement(items, text);
  const found = items[at];
  const item: Agreement = found ? { ...found, scope, by: "human", text } : { id: agreementId(text), scope, by: "human", text, n: 0, since: day, status: "active" };
  return sortAgreements([...items.filter((_, index) => index !== at), item]);
}
export const ackAgreement = (items: readonly Agreement[], id: string): Agreement[] | undefined =>
  items.some((item) => item.id === id) ? items.map((item) => (item.id === id ? { ...item, n: 0, status: "active" } : item)) : undefined;
export const dropAgreement = (items: readonly Agreement[], id: string): Agreement[] | undefined =>
  items.some((item) => item.id === id) ? items.filter((item) => item.id !== id) : undefined;

export function listAgreements(items: readonly Agreement[]): string {
  if (items.length === 0) return "No agreements yet. /agreements add <rule> writes one in your words.";
  const sorted = sortAgreements(items);
  const lines = [...sorted.filter((item) => item.status === "needs-human"), ...sorted.filter((item) => item.status !== "needs-human")].map((item) =>
    [`${item.id}  [${item.scope}] [${item.by}] recorded x${item.n}${item.status === "needs-human" ? "  NEEDS-HUMAN" : ""}`, `  ${item.text}`, `  since ${item.since ?? "?"}, last recorded ${item.last ?? "never"}`].join("\n"),
  );
  return [...lines, "recorded xN: breaks you complained of; an old count may also contain the first mention of a rule and its repetitions."].join("\n");
}

/**
 * What the record says about one agreement, without its text, the keys of requests or the key of a receipt. Receipts
 * outlive a reset and a drop, so a request is looked up also when the agreement is gone.
 */
export function explainAgreement(file: string | undefined, id: string, source?: Source): string {
  const { items, receipts } = readLedger(file);
  const item = items.find((one) => one.id === id);
  const end = file === undefined ? undefined : expiresAt(parseFile(file).header);
  const about = item
    ? [
        `Agreement ${id}, as committed`,
        `written by: ${item.by === "human" ? "you, with /agreements add" : "the agent, which took it from a conversation"}`,
        `scope: ${item.scope === "global" ? "global, a way of working" : "project, this project only"}`,
        `status: ${item.status === "needs-human" ? `needs-human until /agreements ack ${id}` : "active"}`,
        `recorded x${item.n}: a rule starts at 0, and each request in which you complained of a break adds 1. A count of an earlier version may also contain the first mention and repetitions.`,
        `since ${item.since ?? "?"}, last recorded ${item.last ?? "never"}`,
        `expires: ${end === undefined ? "never" : `${new Date(end).toISOString()}, with the whole list`}`,
        "It is no permission for anything.",
      ]
    : [`No agreement has the id ${id} now. /agreements lists them.`];
  const request = source
    ? [
        `request: ${receipts.includes(receiptKey(id, source)) ? "a receipt for it is on record" : "no receipt for it is on record"}. ${item ? "" : "Receipts stay after a drop. "}A receipt says that the request was read for this agreement once; it proves neither that you agreed nor that the rule was broken.`,
      ]
    : ["request: not looked up. Add the session id and the message id to see whether one was read for this agreement."];
  return [...about, ...request].join("\n");
}
