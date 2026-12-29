import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ackAgreement,
  addAgreement,
  agreementId,
  agreementsPath,
  agreementsViolation,
  applyRecords,
  dropAgreement,
  parseRecord,
  readLedger,
  renderLedger,
  type AgreementRecord,
} from "../../src/memory/agreements.ts";
import { compile } from "../../src/memory/compile.ts";
import type { Payload } from "../../src/memory/facts.ts";
import { agreementsFile } from "../../src/memory/jobs.ts";
import { secretLike } from "../../src/memory/files.ts";
import { text } from "../support/fake-api.ts";
import { file, world } from "./support.ts";

let dispose = () => {};
afterEach(() => dispose());

const policy = { needsHumanThreshold: 3, maxItems: 64 };
const said = (messageId: string, rule = "Run the tests before every commit", sessionId = "s1"): AgreementRecord => ({ action: "new", applies: "project", text: rule, date: "2026-03-04", source: { sessionId, messageId } });

test("each request of the person counts once for an agreement; the third break needs the person", () => {
  let ledger = applyRecords([], [said("m1"), said("m1")], policy, []);
  expect(ledger.items).toMatchObject([{ id: agreementId("Run the tests before every commit"), by: "agent", n: 1, status: "active", since: "2026-03-04" }]);
  // Another run reads the same request again.
  ledger = applyRecords(ledger.items, [said("m1"), said("m2"), { action: "reaffirm", id: ledger.items[0]!.id, date: "2026-03-05", text: "Always run the tests before a commit", source: { sessionId: "s1", messageId: "m2" } }], policy, ledger.receipts);
  expect(ledger.items[0]).toMatchObject({ n: 2, status: "active", last: "2026-03-04" });
  ledger = applyRecords(ledger.items, [{ action: "reaffirm", id: ledger.items[0]!.id, date: "2026-03-06", text: "Always run the tests before a commit", source: { sessionId: "s2", messageId: "m9" } }], policy, ledger.receipts);
  expect(ledger.items[0]).toMatchObject({ n: 3, status: "needs-human", last: "2026-03-06", text: "Always run the tests before a commit" });
  expect(ledger.flagged).toEqual([ledger.items[0]!.id]);
  // Reset by the person: the old requests stay counted.
  const reset = ackAgreement(ledger.items, ledger.items[0]!.id)!;
  expect(reset[0]).toMatchObject({ n: 0, status: "active" });
  expect(applyRecords(reset, [said("m1"), said("m2", "Always run the tests before a commit")], policy, ledger.receipts).items[0]).toMatchObject({ n: 0 });
  // Dropped: an old request does not bring it back, a new one does.
  const dropped = dropAgreement(reset, reset[0]!.id)!;
  expect(applyRecords(dropped, [said("m1")], policy, ledger.receipts).items).toEqual([]);
  expect(applyRecords(dropped, [said("m7")], policy, ledger.receipts).items).toHaveLength(1);
  expect(ackAgreement(reset, "0000000000")).toBeUndefined();
});

test("the person's words stay, and at the limit only an unbroken agent item makes room", () => {
  const own = addAgreement([], "Never push to main", "global", "2026-01-01");
  const counted = applyRecords(own, [{ action: "reaffirm", id: own[0]!.id, date: "2026-03-04", text: "Do not push to main", source: { sessionId: "s", messageId: "m" } }], policy, []);
  expect(counted.items[0]).toMatchObject({ by: "human", text: "Never push to main", n: 1 });
  const small = { needsHumanThreshold: 3, maxItems: 2 };
  const two = applyRecords([], [said("a", "Rule one"), said("b", "Rule two")], small, []);
  const third = applyRecords(two.items, [said("c", "Rule three")], small, two.receipts);
  expect(third.items.map((item) => item.text).sort()).toEqual(["Rule three", "Rule two"]);
  expect(third.notes[0]).toContain('"Rule one" made room for "Rule three"');
  const stuck = applyRecords(own.concat(addAgreement([], "Keep it short", "global", "2026-01-01")), [said("d", "Rule four")], small, []);
  expect(stuck.items).toHaveLength(2);
  expect(stuck.notes[0]).toContain("no room");
});

test("the ledger reads back what it wrote, and its counted turns are no secret", () => {
  const applied = applyRecords(addAgreement([], "Never push to main", "global", "2026-01-01"), [said("m1")], policy, []);
  const written = renderLedger(undefined, applied.items, applied.receipts);
  expect(secretLike(written)).toBe(false);
  const back = readLedger(written);
  expect(back.items).toEqual(applied.items);
  expect(back.receipts.sort()).toEqual([...applied.receipts].sort());
  expect(back.problems).toEqual([]);
  expect(readLedger(`${written}- [nowhere] broken line\n`).problems[0]).toContain("expected");
  // What the person changes keeps the turns that were counted.
  expect(readLedger(renderLedger(written, dropAgreement(back.items, back.items[1]!.id)!)).receipts.sort()).toEqual(back.receipts);
});

test("other writers may count and add agent items, never change the person's, lower a count, clear a flag or the counted turns", () => {
  const own = addAgreement([], "Never push to main", "global", "2026-01-01");
  const flagged = applyRecords(own, [said("1", "Rule"), said("2", "Rule"), said("3", "Rule")], policy, []);
  const before = renderLedger(undefined, flagged.items, flagged.receipts);
  const change = (edit: (items: typeof flagged.items) => typeof flagged.items, receipts = flagged.receipts) => agreementsViolation(before, renderLedger(before, edit(flagged.items.map((item) => ({ ...item }))), receipts));
  expect(change((items) => [...items, ...applyRecords([], [said("9", "Another rule")], policy, []).items])).toBeUndefined();
  expect(change((items) => items.map((item) => (item.by === "agent" ? { ...item, n: item.n + 1, text: "Rule, sharper" } : item)))).toBeUndefined();
  expect(change((items) => items.map((item) => (item.by === "human" ? { ...item, text: "Push where you like" } : item)))).toContain("the person's own");
  expect(change((items) => items.filter((item) => item.by !== "human"))).toContain("removed by the person only");
  expect(change((items) => items.map((item) => (item.by === "agent" ? { ...item, n: 1 } : item)))).toContain("only the person resets");
  expect(change((items) => items.map((item) => (item.by === "agent" ? { ...item, status: "active" as const } : item)))).toContain("only they clear it");
  expect(change((items) => items, [])).toContain("turns counted");
  expect(change((items) => [...items, { ...items[0]!, id: agreementId("forged"), text: "forged" }])).toContain("only /agreements add writes");
  expect(agreementsViolation(before, undefined)).toContain("only the person may remove");
});

test("a recorded agreement names a request of the person in the payload", () => {
  const payload = { entries: [{ conversation: "s1", rows: [{ kind: "user", message: "m1" }, { kind: "assistant", message: "m2" }] }] };
  const known = new Set(["0123456789"]);
  expect(parseRecord({ action: "new", applies: "global", text: "  Ask   first ", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }, payload, known)).toMatchObject({ text: "Ask first" });
  for (const [value, said] of [
    [{ action: "new", applies: "global", text: "x", date: "2026-03-04", source: { sessionId: "s1", messageId: "m2" } }, "request of the person"],
    [{ action: "new", applies: "global", text: "x", date: "2026-02-30", source: { sessionId: "s1", messageId: "m1" } }, "date"],
    [{ action: "reaffirm", id: "ffffffffff", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }, "no agreement has the id"],
    [{ action: "new", applies: "global", text: "x <!-- y", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }, "cannot hold"],
    [{ action: "new", applies: "global", text: "x", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" }, by: "human" }, "not a field"],
  ] as const)
    expect(() => parseRecord(value, payload, known)).toThrow(said);
});

test("corrections in the conversation are counted with the facts, the person is told once, and the prompt shows the rules", async () => {
  const made = world({
    facts: (spec) => {
      const payload = JSON.parse(readFileSync(spec.input, "utf8")) as Payload;
      for (const entry of payload.entries)
        for (const row of entry.rows.filter((item) => item.kind === "user" && item.text?.includes("again")))
          appendFileSync(agreementsFile(spec.output), `${JSON.stringify(payload.agreements?.length ? { action: "reaffirm", id: payload.agreements[0]!.id, date: "2026-03-04", source: { sessionId: entry.conversation, messageId: row.message } } : said(row.message, "Run the tests first", entry.conversation))}\n`);
      return [];
    },
  });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { debounceSettles: 1 }, reflection: { enabled: false } });
  await made.turn("you forgot the tests again");
  expect(readLedger(made.repo.read(agreementsPath)).items).toMatchObject([{ text: "Run the tests first", n: 1 }]);
  expect(made.repo.log("HEAD", ["-1"])[0]!.subject).toBe("chore(facts): count 1 agreement");
  await made.turn("again no tests");
  await made.turn("how many times: tests, again");
  const [item] = readLedger(made.repo.read(agreementsPath)).items;
  expect(item).toMatchObject({ n: 3, status: "needs-human" });
  await made.turn("go on");
  await made.turn("and on");
  const told = made.fake.notes.filter(({ message }) => message.includes("Agreement keeps being broken"));
  expect(told).toHaveLength(1);
  expect(told[0]!.message).toContain(`/agreements ack ${item!.id}`);
  const shown = compile(made.repo, made.repo.head()!, { maxEntriesPerDirectory: 40, maxBytes: 0 }).text;
  expect(shown).toContain("- [project] [agent] [broken x3] NEEDS-HUMAN: Run the tests first");
  expect(shown).not.toContain("counted:");
  await made.fake.run("agreements", `ack ${item!.id}`);
  expect(readLedger(made.repo.read(agreementsPath)).items[0]).toMatchObject({ n: 0, status: "active" });
  expect(made.repo.log("HEAD", ["-1"])[0]!.trailers["Numaru-Writer"]).toBe("human-command");
});

test("a reflection that lowers a count or rewords the person's rule keeps the rest of its work, not that", async () => {
  const own = addAgreement([], "Never push to main", "global", "2026-01-01");
  const counted = applyRecords(own, [said("1", "Rule"), said("2", "Rule")], policy, []);
  const ledger = renderLedger(undefined, counted.items, counted.receipts);
  const made = world({
    work: (spec) => {
      writeFileSync(join(spec.worktree, agreementsPath), ledger.replace("n: 2", "n: 0"));
      writeFileSync(join(spec.worktree, "reference", "kept.md"), file("Kept", "yes"));
      return {};
    },
  });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { enabled: false }, reflection: { trigger: { stepCount: 2 } } });
  made.repo.init(new Map([[agreementsPath, ledger], ["reference/old.md", file("Old", "x")]]));
  await made.turn("one");
  await made.turn("two");
  await made.end();
  expect(made.repo.read(agreementsPath)).toBe(ledger);
  expect(made.repo.read("reference/kept.md")).toContain("yes");
  const [result] = readdirSync(join(made.repo.runtime, "reflection", "results")).map((name) => JSON.parse(readFileSync(join(made.repo.runtime, "reflection", "results", name), "utf8")));
  expect(result.detail).toContain("only the person resets that");
});

test("/agreements adds, lists, resets and drops the person's own rules, and the memory tool cannot", async () => {
  const made = world();
  dispose = () => made.fake.dispose();
  made.repo.init(new Map([["system/human.md", file("Human", "x")]]));
  await made.fake.run("agreements", "add --project Never push to main");
  const listed = made.fake.notes.at(-1)!.message;
  const id = agreementId("Never push to main");
  expect(listed).toContain(`${id}  [project] [human] broken x0`);
  expect(listed).toContain("  Never push to main");
  await made.fake.run("agreements", "add");
  expect(made.fake.notes.at(-1)).toMatchObject({ type: "error" });
  const answer = text(await made.fake.call("memory", { op: "str_replace", file_path: agreementsPath, old_string: "Never push to main", new_string: "Push freely", reason: "relax" }));
  expect(answer).toContain("the person's own");
  await made.fake.run("agreements", `drop ${id}`);
  expect(readLedger(made.repo.read(agreementsPath)).items).toEqual([]);
  await made.fake.run("agreements", "drop 0123456789");
  expect(made.fake.notes.at(-1)!.message).toContain("No agreement has the id 0123456789");
});
