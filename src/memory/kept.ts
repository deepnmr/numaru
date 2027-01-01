// What a dream may not take from the memory. It may move lines and point a link at the new place of a note, but no line
// may stand less often afterwards than before. Works on texts alone; the files are put back by `screen`.
import { posix } from "node:path";
import { agreementsPath } from "./agreements.ts";
import { soulPaths } from "./compile.ts";
import { headerPattern } from "./files.ts";

interface Line {
  /** The line as written, with each link into the memory spelled as the path it leads to. */
  exact: string;
  /** The same without the places its links lead to. */
  shape: string;
  to: readonly string[];
}
type Note = readonly Line[];

const linkPattern = /\[\[([^\]\n]+)\]\]|(?<!!)\[([^\]\n]*)\]\((<[^>\n]*>|[^)\s]*)((?:\s[^)\n]*)?)\)/g;
/** The state of an observation is meant to change while its words stay. */
const state = /(<!--(?:(?!-->).)*?\bstatus:\s*)[\w-]+/g;

/** The lines below the header of a note. Blank ones, outer spaces and, outside code, the length of a gap do not count. */
function read(path: string, text: string, known: ReadonlySet<string>): Note {
  const place = (target: string, wiki: boolean): string | undefined => {
    // `[[path]]` is how the instructions and the first notes write about links.
    if (!target || target === "path" || target.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(target)) return undefined;
    const to = posix.normalize(wiki ? target : posix.join(posix.dirname(path), target)).replace(/\/$/, "");
    if (to === ".." || to.startsWith("../")) return undefined;
    return wiki && !known.has(to) && known.has(`${to}.md`) ? `${to}.md` : to;
  };
  const prose = (part: string): Line => {
    const to: string[] = [];
    const plain = part.replace(/\s+/g, " ").replace(state, "$1");
    const spell = (named: boolean) =>
      plain.replace(linkPattern, (whole: string, wiki: string | undefined, label: string, target: string, title: string) => {
        const [, name = "", rest = ""] = /^([^#|]*)(.*)$/.exec(wiki ?? target.replace(/^<|>$/g, ""))!;
        const leads = place(name.trim(), wiki !== undefined);
        if (leads === undefined) return whole;
        if (named) to.push(leads);
        // An anchor belongs to the place, the words that are shown do not.
        const shown = named ? `${leads}${rest}` : wiki === undefined ? "" : rest.replace(/^#[^|]*/, "");
        return wiki === undefined ? `[${label}](${shown}${title})` : `[[${shown}]]`;
      });
    return { exact: spell(true), shape: spell(false), to };
  };
  const plain = text.replace(/\r\n?/g, "\n");
  const header = headerPattern.exec(plain);
  const lines: Line[] = [];
  let fence = "";
  for (const raw of (header ? (header[2] ?? "") : plain).split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const mark = /^(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line);
    if (fence || mark) {
      if (!fence) fence = mark![1]!;
      else if (mark?.[1]!.startsWith(fence) && !mark[2]!.trim()) fence = "";
      lines.push({ exact: line, shape: line, to: [] });
      continue;
    }
    // Every second part is a span of code, which is compared as it is.
    const parts = line.split(/((?<!`)(`+)(?!`).*?(?<!`)\2(?!`))/).filter((_, i) => i % 3 !== 2);
    const spans = parts.map((part, i) => (i % 2 ? { exact: part, shape: part, to: [] } : prose(part)));
    lines.push({ exact: spans.map((span) => span.exact).join(""), shape: spans.map((span) => span.shape).join(""), to: spans.flatMap((span) => span.to) });
  }
  return lines;
}

const tally = (keys: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};
/** The person whose notes a path belongs to: `people/kim.md` and everything in `people/kim/`. Empty for a note of nobody. */
const ownerOf = (path: string): string => /^people\/([^/]+?)(?:\.md)?(?:\/|$)/.exec(path)?.[1] ?? "";
/** How often each line stands in the whole memory, and how often in the notes of each person. */
class Copies {
  private all = new Map<string, number>();
  private owned = new Map<string, Map<string, number>>();
  add(path: string, keys: readonly string[], by: 1 | -1): void {
    const owner = ownerOf(path);
    const own = this.owned.get(owner) ?? new Map<string, number>();
    this.owned.set(owner, own);
    for (const counts of [this.all, own]) for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + by);
  }
  /** What one person's note can count on: the notes of that person and those of nobody. */
  private near(key: string, owner: string): number {
    return (this.owned.get(owner)?.get(key) ?? 0) + (this.owned.get("")?.get(key) ?? 0);
  }
  fewer(than: Copies, key: string, owner: string): boolean {
    return (this.all.get(key) ?? 0) < (than.all.get(key) ?? 0) || (owner !== "" && this.near(key, owner) < than.near(key, owner));
  }
}

/** Whether the front matter forbids every change to a note. */
export const readOnly = (text: string): boolean => /^read_only:[ \t]*["']?true["']?[ \t]*$/m.test(headerPattern.exec(text.replace(/\r\n?/g, "\n"))?.[1] ?? "");

export interface Side {
  /** Every path of the memory, and the texts of its notes. */
  files: Iterable<string>;
  notes: ReadonlyMap<string, string>;
}
/** The memory before and after a job, and what has to go back to the state before. */
export class Kept {
  /** Path and reason of each change that is taken back. */
  readonly back = new Map<string, string>();
  private before = new Map<string, Note>();
  private after = new Map<string, Note>();
  private old: ReadonlySet<string>;
  private files: Set<string>;
  private given: ReadonlySet<string>;
  /** Notes nobody may change, as they were. */
  private fixed: string[];
  /** Files that are back for a link alone: what they held is at its new place, so other notes may lead there. */
  private doubled = new Set<string>();
  /** Everything that is as it was again, also without a reason of its own. */
  private returned = new Set<string>();
  private lost = false;
  private movedFrom: ReadonlyMap<string, string>;
  /** `movedFrom` names the old place of each file git takes for a moved one: when that file goes, its old place is back. */
  constructor(before: Side, after: Side, movedFrom: ReadonlyMap<string, string> = new Map()) {
    this.movedFrom = movedFrom;
    this.old = new Set(before.files);
    this.given = new Set(after.files);
    this.files = new Set(this.given);
    this.fixed = [agreementsPath, ...[...before.notes].filter(([, text]) => readOnly(text)).map(([path]) => path)];
    const known = new Set([...this.old, ...this.files]);
    for (const [path, text] of before.notes) this.before.set(path, read(path, text, known));
    for (const [path, text] of after.notes) this.after.set(path, before.notes.get(path) === text ? this.before.get(path)! : read(path, text, known));
  }

  /** Takes back what the job did to one file. */
  putBack(path: string, reason: string): void {
    this.back.set(path, reason);
    const source = this.movedFrom.get(path);
    if (source !== undefined) this.restore(source);
    this.restore(path);
  }
  private restore(path: string): void {
    const note = this.before.get(path);
    if (note) this.after.set(path, note);
    else this.after.delete(path);
    if (this.old.has(path)) {
      this.files.add(path);
      this.returned.add(path);
    } else this.files.delete(path);
  }

  /**
   * How lines are compared now: as written. Only where a link leads to nothing any more, in an old line or in a note
   * that was moved as a whole, the places of the links do not count, since pointing them elsewhere is a repair. Not
   * so for a link to a file that was taken out again.
   */
  private comparison(): (line: Line) => string {
    const there = new Set(this.files);
    for (const path of this.files) for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) there.add(path.slice(0, at));
    for (const path of this.doubled) there.delete(path);
    const loose = new Set<string>();
    const look = (note: Note) => {
      for (const { shape, to } of note) if (to.some((path) => !there.has(path))) loose.add(shape);
    };
    for (const note of this.before.values()) look(note);
    for (const [path, note] of this.after) if (!this.before.has(path)) look(note);
    const takenOut = (path: string) => this.given.has(path) && !this.files.has(path);
    return ({ exact, shape, to }) => (loose.has(shape) && !to.some(takenOut) ? shape : exact);
  }

  /** Judges a dream: what it lost goes back, and so does what makes no sense without it. */
  settle(): void {
    for (let known = -1; known !== this.back.size; ) {
      known = this.back.size;
      this.lines();
      if (this.lost) this.leftovers();
      this.links();
    }
  }
  /**
   * Puts back the files that are gone although a note links to them that is, or is again, as it was: nobody can point
   * its link elsewhere. The links of a note that comes back this way count as well.
   */
  links(): void {
    const staying = new Set([...this.fixed, ...this.returned]);
    for (const path of staying)
      for (const { to } of this.before.get(path) ?? [])
        for (const gone of to) {
          if (!this.old.has(gone) || this.files.has(gone)) continue;
          this.putBack(gone, `${path} stays as it was and links to this file`);
          this.doubled.add(gone);
          staying.add(gone);
        }
  }

  /**
   * Takes out the new notes that hold no old line: a summary that was to stand for a note which is back now. One that a
   * note which stays links to is kept, and so is what that one links to.
   */
  private leftovers(): void {
    const key = this.comparison();
    // A rule or a fence stands everywhere and says nothing about where a note comes from.
    const old = new Set([...this.before.values()].flatMap((note) => note.map(key)).filter((line) => /[\p{L}\p{N}]/u.test(line)));
    const staying = new Set([...this.after].filter(([path, note]) => this.before.has(path) || note.some((line) => old.has(key(line)))).map(([path]) => path));
    // The loop also comes to what is added on the way.
    for (const path of staying) for (const { to } of this.after.get(path)!) for (const next of to) if (this.after.has(next)) staying.add(next);
    for (const path of [...this.after.keys()]) if (!staying.has(path)) this.putBack(path, "notes of this dream were put back, and this new one holds no line of an old note");
  }

  /**
   * Puts back every note that holds a line less often, as long as some line stands less often in the memory. A line
   * about a person has to stay with that person or in a note of nobody, and one that says who the agent is in its file.
   */
  private lines(): void {
    for (let known = -1; known !== this.back.size; ) {
      known = this.back.size;
      const key = this.comparison();
      const [was, now] = [new Copies(), new Copies()];
      for (const [path, note] of this.before) was.add(path, note.map(key), 1);
      for (const [path, note] of this.after) now.add(path, note.map(key), 1);
      // What goes back in any case comes first: its copies may save another note from going back.
      const soul = (path: string) => soulPaths.includes(path);
      for (const [path, note] of [...this.before].sort(([a], [b]) => Number(soul(b)) - Number(soul(a)))) {
        const held = this.after.get(path) ?? [];
        if (held === note) continue;
        const [old, left] = [tally(note.map(key)), tally(held.map(key))];
        const lost = [...old].filter(([line, copies]) => (left.get(line) ?? 0) < copies && (soul(path) || now.fewer(was, line, ownerOf(path)))).length;
        if (lost === 0) continue;
        this.lost = true;
        this.putBack(path, `${lost} of ${old.size} lines would be gone from ${soul(path) ? "this file" : ownerOf(path) ? "what is kept about this person" : "the memory"}; ${soul(path) ? "its lines stay in it" : "move lines whole or leave them"}`);
        now.add(path, held.map(key), -1);
        now.add(path, note.map(key), 1);
      }
    }
  }
}
