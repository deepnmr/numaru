// Records about people: a card with what stays true, and a dated list of observations.
import { parseFile, renderFile, slugOf } from "./files.ts";
import type { Repo } from "./repo.ts";

export interface PeopleLimits {
  enabled: boolean;
  maxEntries: number;
  maxEntryChars: number;
}
export const prefixes = ["IDENTITY", "ATTRIBUTE", "RELATIONSHIP", "INSTRUCTION"] as const;
export const sections = ["Explicit", "Deductive", "Inductive", "Contradiction"] as const;
export type Section = (typeof sections)[number];
export interface Observation {
  date: string;
  text: string;
  /** Fields of the trailing comment, in their order: src, n, pattern, confidence, status. */
  fields: Record<string, string>;
}
export interface Card {
  lines: { prefix: string; text: string }[];
  observations: Partial<Record<Section, Observation[]>>;
  problems: string[];
}

export function parseCard(body: string, limits: Pick<PeopleLimits, "maxEntries" | "maxEntryChars">): Card {
  const card: Card = { lines: [], observations: {}, problems: [] };
  let section: Section | undefined;
  for (const [i, raw] of body.split("\n").entries()) {
    const line = raw.trim();
    const problem = (text: string) => card.problems.push(`line ${i + 1}: ${text}`);
    const heading = /^##\s+(.+)$/.exec(line);
    const entry = /^-\s+\[(\d{4}-\d{2}-\d{2})\]\s+(.*)$/.exec(line);
    const field = /^([A-Z]+):\s*(.*)$/.exec(line);
    if (line === "") continue;
    if (heading) {
      section = sections.find((name) => name === heading[1]);
      if (!section) problem(`unknown section "${heading[1]}"`);
    } else if (entry) {
      if (!section) {
        problem("an observation outside the known sections");
        continue;
      }
      const comment = /\s*<!--\s*(.+?)\s*-->$/.exec(entry[2]!);
      const fields: Record<string, string> = {};
      for (const piece of comment?.[1]?.split(";") ?? []) {
        const [, key, value] = /^\s*([a-z]+)\s*[:=]\s*(.*?)\s*$/.exec(piece) ?? [];
        if (key && value !== undefined) fields[key] = value;
      }
      (card.observations[section] ??= []).push({ date: entry[1]!, text: comment ? entry[2]!.slice(0, comment.index) : entry[2]!, fields });
    } else if (field) {
      const [, prefix = "", text = ""] = field;
      if (!prefixes.some((name) => name === prefix)) problem(`unknown kind of line "${prefix}"`);
      else if (!text) problem(`${prefix} is empty`);
      else {
        if (text.length > limits.maxEntryChars) problem(`${text.length} characters, at most ${limits.maxEntryChars}`);
        card.lines.push({ prefix, text });
      }
    } else if (!line.startsWith("#") && !section) problem("neither a card line nor an observation");
  }
  if (card.lines.length > limits.maxEntries) card.problems.push(`${card.lines.length} lines, at most ${limits.maxEntries}`);
  return card;
}
export const observationLine = ({ date, text, fields }: Observation): string => {
  const comment = Object.entries(fields).map(([key, value]) => (key === "n" ? `n=${value}` : `${key}: ${value}`));
  return `- [${date}] ${text}${comment.length ? ` <!-- ${comment.join("; ")} -->` : ""}`;
};

/** Two wordings count as the same when they differ only in case, spacing, width or the final punctuation. */
export const sameText = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/<!--[\s\S]*?-->\s*$/, "")
    .trim()
    .replace(/\p{P}+$/u, "")
    .trim();

/** Adds statements under "Explicit". The rest of the file stays as it is, line by line. */
export function addExplicit(body: string, statements: readonly { date: string; text: string }[]): string {
  const lines = body.replace(/\s+$/, "").split("\n");
  let start = lines.findIndex((line) => /^##\s+Explicit\s*$/.test(line));
  if (start < 0) {
    const first = lines.findIndex((line) => /^##\s/.test(line));
    const at = first < 0 ? lines.length : first;
    lines.splice(at, 0, ...(at > 0 && lines[at - 1] !== "" ? [""] : []), "## Explicit", "", ...(first < 0 ? [] : [""]));
    start = lines.indexOf("## Explicit");
  }
  for (const { date, text } of statements) {
    let end = lines.findIndex((line, i) => i > start && /^##\s/.test(line));
    if (end < 0) end = lines.length;
    const clean = text.replace(/\s+/g, " ").trim();
    const at = lines.findIndex((line, i) => i > start && i < end && sameText(/^-\s+\[[^\]]*\]\s+(.*)$/.exec(line)?.[1] ?? "") === sameText(clean));
    if (at >= 0) {
      const [known] = parseCard(`## Explicit\n${lines[at]!}`, { maxEntries: 1, maxEntryChars: 1 }).observations.Explicit!;
      lines[at] = observationLine({ ...known!, date, fields: { ...known!.fields, n: String((Number(known!.fields.n) || 1) + 1) } });
      continue;
    }
    while (end > start + 1 && lines[end - 1]!.trim() === "") end--;
    if (end === start + 1) lines.splice(end++, 0, "");
    lines.splice(end, 0, observationLine({ date, text: clean, fields: {} }));
  }
  return `${lines.join("\n").trim()}\n`;
}

export interface Person {
  slug: string;
  name: string;
  aliases: string[];
  path: string;
  body: string;
}
/** Everybody with a card: the primary human first, the others by name. */
export function people(repo: Repo): Person[] {
  const head = repo.head();
  const paths = head ? [...repo.tree(head).keys()].filter((path) => /^people\/[^/]+\/card\.md$/.test(path)) : [];
  return ["system/human.md", ...paths].flatMap((path) => {
    const slug = path === "system/human.md" ? "human" : path.split("/")[1]!;
    if (slug === "human" && path !== "system/human.md") return [];
    try {
      const { header, body } = parseFile(repo.read(path) ?? "");
      return [{ slug, name: header.description.replace(/^Person\s*-\s*/i, "").trim() || slug, aliases: header.aliases ?? [], path, body }];
    } catch {
      return [];
    }
  });
}
const fold = (text: string) => text.normalize("NFKC").toLowerCase().trim();

/** Finds a person by name or alias. The longest name that fits wins, then the first in alphabetical order. */
export function findPerson(known: readonly Person[], names: readonly string[]): Person | undefined {
  const wanted = names.map(fold);
  return known
    .flatMap((person) => {
      const hits = [person.name, person.slug, ...person.aliases].filter((name) => wanted.includes(fold(name)));
      return hits.length ? [{ person, length: Math.max(...hits.map((name) => name.length)) }] : [];
    })
    .sort((a, b) => b.length - a.length || a.person.slug.localeCompare(b.person.slug))[0]?.person;
}
export function newPerson(known: readonly Person[], name: string, aliases: readonly string[]): Person {
  const base = slugOf(name);
  let slug = base;
  for (let n = 2; slug === "human" || known.some((person) => person.slug === slug); n++) slug = `${base}-${n}`;
  return { slug, name, aliases: [...aliases], path: `people/${slug}/card.md`, body: "" };
}
export const renderNewCard = (person: Person): string =>
  renderFile({ header: { description: `Person - ${person.name}`, kind: "person", aliases: person.aliases, extra: {} }, body: "" });

/** Relationships are read from the cards each time; there is no second copy that could be wrong. */
export function relations(known: readonly Person[], limits: PeopleLimits): { from: string; what: string; to: string; card: boolean }[] {
  return known.flatMap((person) =>
    parseCard(person.body, limits).lines.flatMap(({ prefix, text }) => {
      const [, what, to] = prefix === "RELATIONSHIP" ? (/^(.+?):\s*(.+)$/.exec(text) ?? []) : [];
      return what && to ? [{ from: person.slug, what, to, card: findPerson(known, [to]) !== undefined }] : [];
    }),
  );
}
