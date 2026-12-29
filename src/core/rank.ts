// Finds the stored notes a piece of work may touch. It leans towards finding too much: the resident judge decides.
// Few English notes: every word of a query must occur as written. Korean, Chinese or Japanese text: rarity of words,
// with the text cut into two-character pieces. Many notes: both, joined by rank.

export interface Note {
  name: string;
  description: string;
  body: string;
}
/** Words the judge adds to its own search. They count for less than the words of the query. */
export interface Related {
  synonyms?: readonly string[];
  keywords?: readonly string[];
  related?: readonly string[];
  noteLine?: string;
}

const cjk = String.raw`\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー`;
const pieces = new RegExp(`[${cjk}]+|(?:(?![${cjk}])[\\p{L}\\p{M}\\p{N}])+`, "gu");
const cjkText = new RegExp(`[${cjk}]`, "u");
const han = /^\p{Script=Han}$/u;
const manyNotes = 200;
const cjkShare = 0.1;

/** Folds common English endings, so "rollbacks", "deployment" and "rotated" meet "rollback", "deploy" and "rotation". */
function fold(word: string): string {
  if (word.length <= 3 || !/^[a-z]+$/.test(word)) return word;
  const cut = (text: string, ending: string) => {
    const rest = text.endsWith(ending) ? text.slice(0, -ending.length) : "";
    if (rest.length < 3 || !/[aeiouy]/.test(rest)) return undefined;
    return rest.replace(/([^aeiouylsz])\1$/, "$1");
  };
  let result = word;
  if (/ies$/.test(result) && result.length > 4) result = `${result.slice(0, -3)}y`;
  else if (/(?:sses|(?:ch|sh|x|z)es)$/.test(result)) result = result.slice(0, -2);
  else if (/[^su]s$/.test(result) && !result.endsWith("is")) result = result.slice(0, -1);
  result = cut(result, "ing") ?? cut(result, "ed") ?? result;
  if (/.{4}ment$/.test(result)) result = result.slice(0, -4);
  else if (/[ts]ion$/.test(result) && result.length >= 6) result = result.slice(0, -3);
  else result = cut(result, "ly") ?? result;
  return result.length > 3 && result.endsWith("e") ? result.slice(0, -1) : result;
}

/** `units` are the words and two-character pieces; `extra` the single Chinese characters inside longer runs. */
function split(text: string): { units: string[]; extra: string[] } {
  const units: string[] = [];
  const extra: string[] = [];
  for (const [run] of text.normalize("NFKC").toLowerCase().matchAll(pieces)) {
    units.push(fold(run));
    if (!cjkText.test(run)) continue;
    const letters = [...run];
    if (letters.length > 2) for (let i = 0; i + 1 < letters.length; i++) units.push(letters[i]! + letters[i + 1]!);
    if (letters.length > 1) extra.push(...letters.filter((letter) => han.test(letter)));
  }
  return { units, extra };
}
export const terms = (text: string): string[] => {
  const { units, extra } = split(text);
  return [...units, ...extra];
};

const textOf = (note: Note) => `${note.name}\n${note.description}\n${note.body}`;
const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

function parse(query: string): string[] {
  const phrases = [...query.matchAll(/"([^"]+)"/g)].map((match) => plain(match[1]!));
  const words = query.replace(/"[^"]+"/g, " ").split(/\s+/).map(plain);
  return [...phrases, ...words].filter(Boolean);
}

/** Lower is better: an early occurrence of long words. Undefined when a part of the query is missing. */
function literal(text: string, parts: readonly string[]): number | undefined {
  let score = 0;
  for (const part of parts) {
    const at = text.indexOf(part);
    if (at < 0) return undefined;
    score += part.includes(" ") ? at * 0.1 : at + Math.max(0, 50 - part.length);
  }
  return score;
}

function byWords<T extends Note>(notes: readonly T[], queries: readonly string[]): T[] {
  const parsed = queries.map(parse).filter((parts) => parts.length > 0);
  return notes
    .map((note) => {
      const text = plain(textOf(note));
      const scores = parsed.map((parts) => literal(text, parts)).filter((score) => score !== undefined);
      return { note, score: scores.length > 0 ? Math.min(...scores) : undefined };
    })
    .filter((entry): entry is { note: T; score: number } => entry.score !== undefined)
    .sort((a, b) => a.score - b.score || a.note.name.localeCompare(b.note.name))
    .map((entry) => entry.note);
}

/** Okapi BM25. Notes that hold every unit of the queries stay ahead of what added words find. */
function byRarity<T extends Note>(notes: readonly T[], queries: readonly string[], added: Related = {}): T[] {
  const wanted = new Set(queries.flatMap(terms));
  const weights = new Map<string, number>();
  for (const [weight, texts] of [
    [0.4, [...(added.related ?? []), added.noteLine ?? ""]],
    [0.75, [...(added.synonyms ?? []), ...(added.keywords ?? [])]],
  ] as const)
    for (const term of texts.flatMap(terms)) if (!wanted.has(term)) weights.set(term, weight);
  const units = [...new Set(queries.flatMap((query) => split(query).units))];
  const documents = notes.map((note) => {
    const { units: found, extra } = split(textOf(note));
    const counts = new Map<string, number>();
    for (const term of [...found, ...extra]) counts.set(term, (counts.get(term) ?? 0) + 1);
    return { note, counts, length: found.length };
  });
  const average = documents.reduce((sum, entry) => sum + entry.length, 0) / (documents.length || 1) || 1;
  const rarity = new Map<string, number>();
  for (const term of [...wanted, ...weights.keys()]) {
    const holding = documents.filter((entry) => entry.counts.has(term)).length;
    rarity.set(term, Math.log(1 + (documents.length - holding + 0.5) / (holding + 0.5)));
  }
  return documents
    .map(({ note, counts, length }) => {
      const worth = (term: string) => {
        const count = counts.get(term) ?? 0;
        return (rarity.get(term)! * count * 2.5) / (count + 1.5 * (0.25 + (0.75 * length) / average));
      };
      let score = 0;
      for (const term of wanted) score += worth(term);
      const full = weights.size > 0 && units.every((unit) => counts.has(unit));
      if (!full) for (const [term, weight] of weights) score += weight * worth(term);
      return { note, score, full };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => Number(b.full) - Number(a.full) || b.score - a.score || a.note.name.localeCompare(b.note.name))
    .map((entry) => entry.note);
}

function joined<T extends Note>(notes: readonly T[], queries: readonly string[]): T[] {
  const literalHits = byWords(notes, queries);
  const rare = byRarity(notes, queries);
  // The order of literal hits says where a word stands, not how well it fits: each votes like a first place.
  const votes = new Map<T, number>(literalHits.map((note) => [note, 1 / 61]));
  rare.forEach((note, i) => votes.set(note, (votes.get(note) ?? 0) + 1 / (61 + i)));
  const place = new Map(rare.map((note, i) => [note, i]));
  const at = (note: T) => place.get(note) ?? Number.MAX_SAFE_INTEGER;
  const order = [...votes.keys()].sort((a, b) => votes.get(b)! - votes.get(a)! || at(a) - at(b) || a.name.localeCompare(b.name));
  // An English phrase found word for word is the strongest sign there is: its note keeps the first place.
  const phrases = queries.filter((query) => !cjkText.test(query) && /\s/.test(query.trim()));
  const leader = byWords(notes, phrases)[0];
  return leader ? [leader, ...order.filter((note) => note !== leader)] : order;
}

export type Strategy = "words" | "rarity" | "joined";
export function strategyFor(notes: readonly Note[], queries: readonly string[]): Strategy {
  if (notes.length >= manyNotes) return "joined";
  if (queries.some((query) => cjkText.test(query))) return "rarity";
  const letters = notes.map(textOf).join("").match(/\p{L}/gu) ?? [];
  return letters.filter((letter) => cjkText.test(letter)).length >= Math.max(1, letters.length * cjkShare) ? "rarity" : "words";
}

/** Best first. */
export function rank<T extends Note>(notes: readonly T[], queries: readonly string[], limit: number, added?: Related): T[] {
  if (notes.length === 0 || queries.every((query) => terms(query).length === 0)) return [];
  const strategy = strategyFor(notes, queries);
  const found = strategy === "words" ? byWords(notes, queries) : strategy === "rarity" ? byRarity(notes, queries) : joined(notes, queries);
  const extra = [...(added?.synonyms ?? []), ...(added?.keywords ?? []), ...(added?.related ?? []), added?.noteLine ?? ""];
  if (extra.every((text) => terms(text).length === 0)) return found.slice(0, limit);
  // What an exact lookup finds stays in front; the added words only bring more notes behind it.
  const exact = strategy === "rarity" ? [] : byWords(notes, queries);
  return [...exact, ...byRarity(notes, queries, added).filter((note) => !exact.includes(note))].slice(0, limit);
}

const fillers = new Set(
  (
    "about after again all also always and any are aren back been before being both but can come could couldn did didn does doesn doing " +
    "done down each even few for from get gets getting give going gonna got had hadn has hasn have haven having her here hers him his how " +
    "into isn its ive just lets like look looking made make may might more most much must need next not now off once only other our out " +
    "over own per please same see shall she should shouldn some still such sure than that thats the their them then there these they " +
    "theyre this those through too under until use used using very via want was wasn well were weren what whats when where which while who " +
    "why will with without wont would yes yet you your youre youve " +
    "거기 거야 그거 그게 그냥 그러니까 그러면 그런데 그래서 그리고 누가 보자 아니 아니야 어디 어떻게 이거 이게 이제 있어요 저거 저게 저기 정말 진짜 합니다 " +
    "하고 했어 했어요 해줘 해주세요"
  ).split(" "),
);
const commands = new Set(
  (
    "awk bash bun bunx cat curl echo env eval export false find git grep head jq mkdir node npm npx pnpm printf read sed set sort tail tee " +
    "timeout true uniq xargs zsh"
  ).split(" "),
);
const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const telling = (word: string) => word.length >= (/^[\x20-\x7e]+$/.test(word) ? 3 : 2) && !fillers.has(word);

/** Newest text first; in it the words that few texts share, then the long ones. */
function telltale(texts: readonly string[]): string[] {
  const seen = new Map<string, { first: number; spread: number }>();
  texts.forEach((text, i) => {
    for (const word of new Set(tokens(text)))
      if (telling(word)) seen.set(word, { first: seen.get(word)?.first ?? i, spread: (seen.get(word)?.spread ?? 0) + 1 });
  });
  return [...seen]
    .sort(([a, x], [b, y]) => x.first - y.first || x.spread - y.spread || b.length - a.length)
    .map(([word]) => word);
}

/** Turns recent prompts and tool arguments, both newest first, into a few short queries. */
export function planQueries(prompts: readonly string[], toolTexts: readonly string[] = []): string[] {
  const singles = telltale(prompts).slice(0, 2);
  const paths = new Set(toolTexts.filter((text) => /\/|\.[a-z0-9]{1,6}$/i.test(text)).flatMap(tokens));
  const fromTools = telltale(toolTexts)
    .filter((word) => !singles.includes(word) && !commands.has(word))
    .sort((a, b) => Number(paths.has(b)) - Number(paths.has(a)))
    .slice(0, 2);
  const phrases: string[] = [];
  for (const text of [...prompts, ...toolTexts]) {
    const list = tokens(text);
    for (let i = 0; i + 1 < list.length && phrases.length < 2; i++)
      if (telling(list[i]!) && telling(list[i + 1]!)) phrases.push(`"${list[i]} ${list[i + 1]}"`);
    if (phrases.length > 0) break;
  }
  return [...new Set([...singles, ...fromTools, ...phrases])].slice(0, toolTexts.length > 0 ? 6 : 4);
}

const excerptChars = 200;
/** Lower case with the same UTF-16 length, so that a place found in it is the same place in the text. */
export function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let folded = "";
  for (const char of text) {
    const one = char.toLowerCase();
    folded += one.length === char.length ? one : char;
  }
  return folded;
}
const surrogate = (code: number, low: boolean) => code >= (low ? 0xdc00 : 0xd800) && code <= (low ? 0xdfff : 0xdbff);
/** Never cuts a character made of two UTF-16 units in half. */
export function cut(text: string, start: number, end: number): string {
  let from = start;
  let to = Math.min(end, text.length);
  if (from > 0 && from < to && surrogate(text.charCodeAt(from), true) && surrogate(text.charCodeAt(from - 1), false)) from++;
  if (to > from && to < text.length && surrogate(text.charCodeAt(to - 1), false) && surrogate(text.charCodeAt(to), true)) to--;
  return text.slice(from, to).trim();
}

/**
 * At most 200 characters of a body around the words that found it. The window starts around the first match, unless
 * a later one holds more of the words whole; then it begins at the first word of the tightest such passage. A list of
 * fallback words counts only when no word of the lists before it occurs.
 */
export function excerpt(body: string, ...lists: readonly (readonly string[])[]): string {
  const text = body.replace(/\s+/g, " ").trim();
  const low = foldCase(text);
  let words: { needle: string; first: number }[] = [];
  for (const list of lists) {
    words = [...new Set(list.map((word) => foldCase(word.replace(/\s+/g, " ").trim())).filter(Boolean))]
      .map((needle) => ({ needle, first: low.indexOf(needle) }))
      .filter(({ first }) => first >= 0);
    if (words.length > 0) break;
  }
  if (words.length === 0) return cut(text, 0, excerptChars);
  const lead = words.reduce((a, b) => (b.first < a.first ? b : a));
  const end = Math.min(text.length, Math.max(0, lead.first - Math.floor((excerptChars - lead.needle.length) / 2)) + excerptChars);
  const start = Math.max(0, end - excerptChars);
  /** How many words lie whole in the window that starts at `from`, given where each occurs next, and where they lie. */
  const held = (from: number, places: readonly number[]) => {
    let count = 0;
    let first = Infinity;
    let last = -1;
    words.forEach(({ needle }, i) => {
      const at = places[i]!;
      if (at < from || at + needle.length > from + excerptChars) return;
      count++;
      first = Math.min(first, at);
      last = Math.max(last, at + needle.length);
    });
    return { count, first, span: last - first };
  };
  const base = held(start, words.map(({ needle }) => low.indexOf(needle, start)));
  if (base.count === words.length) return cut(text, start, end);
  let best: ReturnType<typeof held> | undefined;
  const better = (found: ReturnType<typeof held>) =>
    found.count > base.count && (!best || found.count > best.count || (found.count === best.count && (found.span < best.span || (found.span === best.span && found.first < best.first))));
  // One place per word, moved forward together: the cost stays the length of the body times the number of words.
  const next = words.map(({ first }) => first);
  const lastStart = Math.max(0, text.length - excerptChars);
  for (;;) {
    const at = Math.min(...next.filter((place) => place >= 0));
    if (!Number.isFinite(at) || at > lastStart) break;
    const found = held(at, next);
    if (better(found)) best = found;
    words.forEach(({ needle }, i) => {
      if (next[i] === at) next[i] = low.indexOf(needle, at + 1);
    });
  }
  if (lastStart > 0) {
    const tail = held(lastStart, words.map(({ needle }) => low.indexOf(needle, lastStart)));
    if (better(tail)) best = tail;
  }
  return best ? cut(text, best.first, best.first + excerptChars) : cut(text, start, end);
}

/** The words an excerpt looks for: those of the queries as written, else their pieces, else single Chinese characters. */
export function excerptWords(queries: readonly string[]): string[][] {
  const pieces = queries.map((query) => split(query));
  return [queries.flatMap(parse), [...new Set(pieces.flatMap(({ units }) => units.filter((unit) => [...unit].length > 1)))], [...new Set(pieces.flatMap(({ extra }) => extra))]];
}
