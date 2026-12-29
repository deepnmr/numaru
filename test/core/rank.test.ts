import { expect, test } from "bun:test";
import { excerpt, excerptWords, planQueries, rank, strategyFor, type Note } from "../../src/core/rank.ts";

const note = (name: string, description: string): Note => ({ name, description, body: "" });
const names = (notes: Note[]) => notes.map((item) => item.name);
const filler = Array.from({ length: 200 }, (_, i) => note(`filler-${i}`, `topic number ${i}`));

test("few English notes need every word, Korean ones meet by pieces, many notes use both", () => {
  const few = [note("a", "deploy port conflict"), note("b", "deploy key")];
  expect(strategyFor(few, ["deploy"])).toBe("words");
  expect(names(rank(few, ["port deploy"], 5))).toEqual(["a"]);
  expect(names(rank(few, ["ports"], 5))).toEqual([]);
  const korean = [note("k", "퍼블리시 절차"), note("e", "other thing")];
  expect(strategyFor(few, ["퍼블리시할"])).toBe("rarity");
  expect(names(rank(korean, ["퍼블리시할"], 5))).toEqual(["k"]);
  const many = [...filler, note("roll", "how a rollback went"), note("exact", "the blue rollback button and more words around it")];
  expect(strategyFor(many, ["x"])).toBe("joined");
  expect(names(rank(many, ["rollbacks"], 1))).toEqual(["roll"]);
  expect(names(rank(many, ["rollback", '"blue rollback"'], 2))).toEqual(["exact", "roll"]);
});

test("added words bring more notes behind an exact hit", () => {
  const notes = [note("exact", "token rotation"), note("near", "credential renewal"), note("far", "calendar")];
  expect(names(rank(notes, ["rotation"], 5))).toEqual(["exact"]);
  expect(names(rank(notes, ["rotation"], 5, { synonyms: ["renewal"], related: ["calendar"] }))).toEqual(["exact", "near", "far"]);
});

test("queries come from telling words, tool paths before command names, and neighbouring words", () => {
  expect(planQueries(["please fix the checkout latency"])).toEqual(["checkout", "latency", '"fix the"'].filter((q) => !q.includes("the")).concat(['"checkout latency"']));
  expect(planQueries(["go"], ["git grep foo", "src/billing/tax.ts"])).toContain("billing");
  expect(planQueries(["이제 퍼블리시할 차례야"])[0]).toBe("퍼블리시할");
});

test("an excerpt keeps its place where lower case is longer, never splits a character, and prefers the passage with most words", () => {
  expect(excerpt(`${"İ".repeat(100)} zebra here`, ["zebra"])).toContain("zebra here");
  const faces = excerpt(`a${"😀".repeat(150)}`, ["a"]);
  expect(faces.length).toBeLessThanOrEqual(200);
  expect(faces).toBe(`a${"😀".repeat(99)}`);
  const body = `Orchard history: ${"filler ".repeat(60)}The orchard release needs approval from the lead. ${"more ".repeat(40)}`;
  expect(excerpt(body, ["orchard", "release", "approval"])).toStartWith("orchard release needs approval");
  expect(excerpt("short text with zebra", ["zebra"])).toBe("short text with zebra");
  expect(excerpt("메모리 정리 규칙: 오래된 노트", ...excerptWords(["메모리를"]))).toBe("메모리 정리 규칙: 오래된 노트");
  expect(excerpt("x".repeat(300), ["absent"])).toHaveLength(200);
});
