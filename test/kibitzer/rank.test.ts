import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planQueries, rank, strategyFor, type Note } from "../../src/kibitzer/rank.ts";
import { effective, defaults } from "../../src/kibitzer/settings.ts";
import { searchFiles } from "../../src/kibitzer/workspace.ts";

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

test("the project search takes patterns, honours gitignore and has a time limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "numaru-scan-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.ts"), "const Port = 8080;\nport");
    writeFileSync(join(root, "ignored.txt"), "port");
    writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
    expect(await searchFiles(root, "port\\b", ".", true)).toContain("ignored.txt:1");
    Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    expect(await searchFiles(root, "^const \\w+ = \\d{4}")).toBe("src/a.ts:1: const Port = 8080;");
    expect(await searchFiles(root, "port", ".", true)).not.toContain("ignored");
    expect(() => searchFiles(root, "(")).toThrow();
    expect(await searchFiles(root, "port", ".", false, 0)).toContain("took too long");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a project can have its own values", () => {
  const settings = { ...defaults, projects: { "/p": { maxItems: 1, eventCaps: { prompt: 10 } } } };
  expect(effective(settings, "/p")).toMatchObject({ maxItems: 1, toolBudget: 8, eventCaps: { prompt: 10, assistant: 1500 } });
  expect(effective(settings, "/q").maxItems).toBe(2);
});
