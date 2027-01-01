import { expect, test } from "bun:test";
import { Kept } from "../../src/memory/kept.ts";

const side = (notes: Record<string, string>, more: readonly string[] = []) => ({ files: [...Object.keys(notes), ...more], notes: new Map(Object.entries(notes)) });
const check = (before: Record<string, string>, after: Record<string, string>) => {
  const kept = new Kept(side(before), side(after));
  kept.settle();
  return [...kept.back.keys()].sort();
};

test("lines are compared as written, apart from outer spaces and gaps outside code", () => {
  const same = (old: string, now: string) => check({ "notes/a.md": old }, { "notes/a.md": now }).length === 0;
  expect(same("- a  b\r\n\n  - c", "- a b\n- c")).toBe(true);
  for (const [old, now] of [["- a", "* a"], ["1. a", "2. a"], ["Port 80", "port 80"], ["`a  b`", "`a b`"], ["```\na  b\n```", "```\na b\n```"], ["x <!-- src: m1 -->", "x"], ["[a](https://x.org/1)", "[a](https://x.org/2)"]])
    expect(same(old!, now!)).toBe(false);
});

test("a long line of half-written links is read in time", () => {
  const started = performance.now();
  expect(check({ "notes/a.md": "[a](".repeat(5000) }, {})).toEqual(["notes/a.md"]);
  expect(performance.now() - started).toBeLessThan(5000);
  expect(check({ "notes/a.md": '[x](b.md "A title")', "notes/b.md": "b" }, { "notes/a.md": '[x](../reference/b.md "A title")', "reference/b.md": "b" })).toEqual([]);
});

test("a front matter is no line, and a note of nothing else does not count as text", () => {
  expect(check({ "notes/a.md": "---\ndescription: A\n---\nx" }, { "notes/a.md": "---\ndescription: B\n---\nx" })).toEqual([]);
  expect(check({ "notes/a.md": "---\ndescription: A\n---" }, {})).toEqual([]);
});

test("a link may follow its note and be repaired, but not lead elsewhere while its note stands", () => {
  const see = { "notes/a.md": "see [[reference/x|X]] and [x](../reference/x.md)", "reference/x.md": "text" };
  expect(check(see, { "notes/a.md": "see [[reference/y/x.md|X]] and [x](../reference/y/x.md)", "reference/y/x.md": "text" })).toEqual([]);
  expect(check({ ...see, "reference/y.md": "other" }, { ...see, "reference/y.md": "other", "notes/a.md": "see [[reference/y|X]] and [x](../reference/x.md)" })).toEqual(["notes/a.md"]);
  // Another spelling of the same place, and a repair of a link that led nowhere before.
  expect(check(see, { ...see, "notes/a.md": "see [[reference/x.md|X]] and [x](../reference/x.md)" })).toEqual([]);
  expect(check({ "notes/a.md": "[[gone.md]]", "notes/b.md": "b" }, { "notes/a.md": "[[notes/b.md]]", "notes/b.md": "b" })).toEqual([]);
  // A note that moved with its relative links as they were keeps its words.
  expect(check({ "notes/a.md": "see [b](b.md)", "notes/b.md": "b" }, { "reference/a.md": "see [b](b.md)", "notes/b.md": "b" })).toEqual([]);
  // A place inside code is no link.
  expect(check({ "notes/a.md": "`[[gone.md]]`" }, { "notes/a.md": "`[[notes/b.md]]`" })).toEqual(["notes/a.md"]);
});

test("a line about a person stays with that person or in a note of nobody", () => {
  const cards = { "people/kim/card.md": "likes tea\nIDENTITY: Kim", "people/lee.md": "IDENTITY: Lee" };
  expect(check(cards, { "people/kim/card.md": "IDENTITY: Kim", "people/lee.md": "IDENTITY: Lee\nlikes tea" })).toEqual(["people/kim/card.md"]);
  expect(check(cards, { ...cards, "people/kim/card.md": "IDENTITY: Kim", "people/kim/observations.md": "likes tea" })).toEqual([]);
  expect(check(cards, { ...cards, "people/kim/card.md": "IDENTITY: Kim", "reference/tea.md": "likes tea" })).toEqual([]);
  // The same words about two people are two facts, also when a third copy about one of them is new.
  const both = { "people/kim/card.md": "likes tea", "people/lee.md": "likes tea" };
  expect(check(both, { "people/lee.md": "likes tea\nlikes tea" })).toEqual(["people/kim/card.md"]);
  // The record of one person is no part of another whose name begins alike.
  expect(check({ "people/kim/card.md": "likes tea" }, { "people/kimberly/card.md": "likes tea" })).toEqual(["people/kim/card.md"]);
});

test("a line that says who the agent is stays in its file, whatever other copies there are", () => {
  for (const path of ["system/persona.md", "system/identity.md", "system/boundaries.md"]) {
    expect(check({ [path]: "- mine\n- rest" }, { [path]: "- rest", "reference/self.md": "- mine" })).toEqual([path]);
    expect(check({ [path]: "- mine" }, { [path]: "- new\n- mine" })).toEqual([]);
  }
  // The copy that returns to the persona is enough for the other note.
  expect(check({ "notes/a.md": "- mine", "system/persona.md": "- mine" }, { "notes/b.md": "- mine" })).toEqual(["system/persona.md"]);
});

test("a note that goes back takes the lines it was given with it, so that others follow", () => {
  // b took the line of a; b goes back for a line of its own, and a has to follow.
  expect(check({ "notes/a.md": "one\ntwo", "notes/b.md": "three" }, { "notes/a.md": "two", "notes/b.md": "one" })).toEqual(["notes/a.md", "notes/b.md"]);
  // With a third copy somewhere else only the one note is needed.
  expect(check({ "notes/a.md": "one", "notes/b.md": "one" }, { "notes/c.md": "one" })).toHaveLength(1);
});

test("when a note goes back, a new note without an old line goes as well unless a note that stays leads to it", () => {
  const before = { "notes/a.md": "one\ntwo\n---", "notes/b.md": "three" };
  const after = { "notes/b.md": "three\nsee [[notes/linked.md]]", "ARCHIVE.md": "a: one and two\n---", "notes/linked.md": "new, see [next](next.md)", "notes/next.md": "new as well", "notes/holds.md": "two\nand more" };
  expect(check(before, after)).toEqual(["ARCHIVE.md", "notes/a.md"]);
  // New notes that only lead to each other do not keep each other.
  expect(check(before, { "notes/b.md": "three", "notes/x.md": "[[notes/y.md]]", "notes/y.md": "[[notes/x.md]]" })).toEqual(["notes/a.md", "notes/x.md", "notes/y.md"]);
});

test("a dream that lost nothing keeps its new notes", () => {
  expect(check({ "notes/a.md": "one" }, { "notes/a.md": "one", "notes/new.md": "learned today" })).toEqual([]);
});

test("a link to a new note that is taken out is no repair, so the note that held it goes back", () => {
  const before = { "notes/a.md": "one\ntwo", "notes/b.md": "see [[notes/a.md]]" };
  expect(check(before, { "notes/b.md": "see [[notes/short.md]]", "notes/short.md": "one and two" })).toEqual(["notes/a.md", "notes/b.md", "notes/short.md"]);
});

test("a file that a note which stays as it was links to cannot go, and neither can what that file links to", () => {
  const fixed = "---\ndescription: F\nread_only: true\n---\nsee [[reference/a.md]] and [run](run.sh)";
  const before = { "reference/fixed.md": fixed, "reference/a.md": "a, see [[reference/b]]", "reference/b.md": "b", "notes/c.md": "see [[reference/a.md]]" };
  const moved = { "reference/fixed.md": fixed, "notes/a.md": "a, see [[notes/b.md]]", "notes/b.md": "b", "notes/c.md": "see [[notes/a.md]]" };
  const kept = new Kept(side(before, ["reference/run.sh", "reference/gone.sh"]), side(moved));
  kept.settle();
  // The note that follows the text to its new place may do so: the text is there.
  expect([...kept.back.keys()].sort()).toEqual(["reference/a.md", "reference/b.md", "reference/run.sh"]);
  expect(kept.back.get("reference/b.md")).toBe("reference/a.md stays as it was and links to this file");
});

test("the agreements and a note that goes back hold what they link to", () => {
  const agreements = { "system/agreements.md": "- rule, see [[reference/why.md]]" };
  expect(check({ ...agreements, "reference/why.md": "why" }, { ...agreements, "notes/why.md": "why" })).toEqual(["reference/why.md"]);
  const before = { "notes/a.md": "one\nsee [[notes/b.md]]", "notes/b.md": "two" };
  expect(check(before, { "notes/a.md": "see [[reference/b.md]]", "reference/b.md": "two" })).toEqual(["notes/a.md", "notes/b.md"]);
  // A link of a note that may be changed holds nothing.
  expect(check(before, { "notes/a.md": "one\nsee [[reference/b.md]]", "reference/b.md": "two" })).toEqual([]);
});

test("a file refused for another reason brings its old place back, and the links there count", () => {
  const before = { "notes/a.md": "see [[notes/b.md]]", "notes/b.md": "b" };
  const kept = new Kept(side(before), side({ "reference/a.md": "see [[reference/b.md]]", "reference/b.md": "b" }), new Map([["reference/a.md", "notes/a.md"]]));
  kept.putBack("reference/a.md", "refused");
  kept.links();
  expect([...kept.back.keys()]).toEqual(["reference/a.md", "notes/b.md"]);
});
