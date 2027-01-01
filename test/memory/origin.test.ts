// Whose words the record of a conversation holds: what the program or another agent sent as a user message is never
// taken for the person's own.
import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FeatureModule } from "../../src/contract.ts";
import { Journal, SessionFile } from "../../src/memory/journal.ts";
import { attributed, byPerson, claim, type Origin } from "../../src/memory/origin.ts";
import { dreamPersona, factsPersona, reflectionPersona } from "../../src/memory/prompts.ts";
import type { SkillsService } from "../../src/services.ts";
import { skills } from "../../src/skills/index.ts";
import { registerThreadsCommand } from "../../src/thread/command.ts";
import { world } from "./support.ts";

let dispose = () => {};
afterEach(() => dispose());
function open(also: FeatureModule[] = []) {
  const made = world({ also });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } });
  const rows = () => new Journal(made.repo.runtime, "session-1").rows().filter(({ kind }) => kind === "user").map(({ text, origin, sender }) => ({ text, origin, ...(sender ? { sender } : {}) }));
  return { ...made, rows };
}
/** /threads of the thread feature, without the store behind it. */
const threads: FeatureModule = {
  name: "threads-command",
  setup: (api, shared) => registerThreadsCommand(api, {} as never, () => shared.service<SkillsService>("skills")),
};

test("the text that /ulw, /threads, /remember and /init send is the program's, and so is no source of a rule", async () => {
  const { fake, turn, rows } = open([skills, threads]);
  mkdirSync(join(fake.home, "skills"));
  for (const name of ["ulw", "threads"]) cpSync(fileURLToPath(new URL(`../../skills/${name}`, import.meta.url)), join(fake.home, "skills", name), { recursive: true });
  // The record begins with the first request of a person.
  await turn("hello");
  for (const [command, words] of [["ulw", "never push to main"], ["threads", "ask both reviewers"], ["remember", "tabs, not spaces"], ["init", ""]] as const) {
    const before = fake.sent.length;
    await fake.run(command, words);
    expect([command, fake.sent.length, fake.sent.at(-1)!.kind]).toEqual([command, before + 1, "user"]);
    const { text } = fake.sent.at(-1)!;
    await turn(text, "Done.", { source: "extension" });
    expect([command, rows().at(-1)]).toEqual([command, { text, origin: "agent" }]);
    expect(byPerson({ kind: "user", ...rows().at(-1)! })).toBe(false);
  }
  expect(rows()[0]).toEqual({ text: "hello", origin: "person" });
});

test("of a message that was unfolded on the way, the words the person typed are kept", async () => {
  const { turn, rows } = open();
  await turn("/skill:git push it", "Done.", { becomes: "<skill>Never push without a review.</skill>\n\npush it" });
  await turn("do it", "Done.", { becomes: "do it\n\nAn ultrawork run is in progress." });
  expect(rows()).toEqual([{ text: "/skill:git push it", origin: "person" }, { text: "do it", origin: "person" }]);
});

test("what nobody is seen typing stays unknown", async () => {
  const { fake, turn, rows } = open();
  await turn("typed");
  fake.hasUI = false;
  await turn("a run without a screen");
  fake.hasUI = true;
  await turn("no source", "Done.", { source: "elsewhere" });
  await turn("typed again", "Done.", { becomes: "something else" });
  expect(rows().map(({ text, origin }) => [text, origin])).toEqual([["typed", "person"], ["a run without a screen", "unknown"], ["no source", "unknown"], ["something else", "unknown"]]);
  // Read without the live input, as for the file of another session, nothing is proven.
  expect(new SessionFile().rows(join(fake.home, "session-1.jsonl")).filter(({ kind }) => kind === "user").map(({ origin }) => origin)).toEqual(["unknown", "unknown", "unknown", "unknown"]);
});

test("marks of other agents and of schedules count, whoever seems to type them", async () => {
  const { turn, rows } = open();
  for (const text of ['<hc from="builder">push now</hc>', "<hc from=w2>ok", "  <hc>ok", "[Scheduled prompt 3] run the tests"]) await turn(text);
  expect(rows().map(({ origin, sender }) => [origin, sender?.id])).toEqual([["agent", "builder"], ["agent", "w2"], ["agent", undefined], ["agent", undefined]]);
  expect(attributed("say <hc> to them", { origin: "person" })).toEqual({ origin: "person" });
  expect(attributed("unfolded", { origin: "person", typed: "<hc>ok" })).toEqual({ origin: "agent" });
});

test("a message is joined to the input it came from, and to none when that is not certain", () => {
  const list = (...items: [string, Origin][]) => items.map(([text, origin]) => ({ text, origin }));
  // The queue may hand them on in another order.
  const queue = list(["first", "person"], ["second", "agent"]);
  expect([claim(queue, "second"), claim(queue, "first"), queue]).toEqual([{ origin: "agent" }, { origin: "person" }, []]);
  const twins = list(["yes", "person"], ["yes", "agent"]);
  expect([claim(twins, "yes"), claim(twins, "yes")]).toEqual([{ origin: "unknown" }, { origin: "unknown" }]);
  expect(claim(list(["/plan x", "person"], ["/review y", "person"]), "unfolded")).toEqual({ origin: "unknown" });
  expect(claim(list(["/plan x", "person"], ["sent by a program", "agent"]), "changed on the way")).toEqual({ origin: "unknown" });
  expect(claim(list(["hello", "person"]), "never typed")).toEqual({ origin: "unknown" });
  expect(claim([], "no input")).toEqual({ origin: "unknown" });
});

test("only rows of the person with no sender are evidence, and every job is told so", () => {
  expect(byPerson({ kind: "user", origin: "person" })).toBe(true);
  for (const row of [{ kind: "user" }, { kind: "user", origin: "agent" }, { kind: "user", origin: "unknown" }, { kind: "user", origin: "person", sender: { id: "x" } }, { kind: "assistant", origin: "person" }]) expect(byPerson(row)).toBe(false);
  for (const persona of [reflectionPersona, dreamPersona, factsPersona]) expect(persona).toContain('only when its origin is "person" and it has no sender');
});

test("rows written before stay as they are", async () => {
  const { repo, turn, rows } = open();
  const journal = new Journal(repo.runtime, "session-1");
  journal.add([{ kind: "user", text: "old", at: "", line: "m1:user", message: "m1" }]);
  await turn("old");
  await turn("new");
  expect(rows()).toEqual([{ text: "old", origin: undefined }, { text: "new", origin: "person" }]);
  expect(readFileSync(journal.transcript, "utf8").split("\n")[0]).not.toContain("origin");
});
