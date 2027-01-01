import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
const breaks = (rule: string, ...messages: string[]) => messages.map((messageId): AgreementRecord => ({ action: "reaffirm", id: agreementId(rule), date: "2026-03-04", source: { sessionId: "s1", messageId } }));

test("each request of the person counts once for an agreement; stating it counts nothing, and the third break needs the person", () => {
  let ledger = applyRecords([], [said("m1"), said("m1")], policy, []);
  expect(ledger.items).toMatchObject([{ id: agreementId("Run the tests before every commit"), by: "agent", n: 0, status: "active", since: "2026-03-04" }]);
  const id = ledger.items[0]!.id;
  const broke = (messageId: string, date: string, more = {}): AgreementRecord => ({ action: "reaffirm", id, date, source: { sessionId: "s1", messageId }, ...more });
  // The same rule in three more requests: each leaves its receipt, nothing was broken.
  ledger = applyRecords(ledger.items, ["m2", "m3", "m4"].map((message) => ({ ...said(message), date: "2026-03-05" })), policy, ledger.receipts);
  expect(ledger.items[0]).toMatchObject({ n: 0, status: "active", last: "2026-03-04" });
  expect(ledger.receipts).toHaveLength(4);
  // Another run reads the same request again.
  ledger = applyRecords(ledger.items, [broke("m5", "2026-03-05"), broke("m5", "2026-03-05"), broke("m6", "2026-03-05")], policy, ledger.receipts);
  ledger = applyRecords(ledger.items, [broke("m5", "2026-03-06")], policy, ledger.receipts);
  expect(ledger.items[0]).toMatchObject({ n: 2, status: "active", last: "2026-03-05" });
  ledger = applyRecords(ledger.items, [broke("m9", "2026-03-06", { text: "Always run the tests before a commit" })], policy, ledger.receipts);
  expect(ledger.items[0]).toMatchObject({ id, n: 3, status: "needs-human", last: "2026-03-06", text: "Always run the tests before a commit" });
  expect(ledger.flagged).toEqual([id]);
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

test("a threshold of one flags the first break, not the rule itself", () => {
  const strict = { needsHumanThreshold: 1, maxItems: 64 };
  const stated = applyRecords([], [said("m1")], strict, []);
  expect(stated).toMatchObject({ items: [{ n: 0, status: "active" }], flagged: [] });
  const { id } = stated.items[0]!;
  expect(applyRecords(stated.items, [{ action: "reaffirm", id, date: "2026-03-05", source: { sessionId: "s1", messageId: "m2" } }], strict, stated.receipts)).toMatchObject({ items: [{ n: 1, status: "needs-human" }], flagged: [id] });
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
  // One recorded break protects an item, also one that an earlier version counted; the oldest without any goes.
  const once = two.items.map((item) => (item.text === "Rule one" ? { ...item, n: 1 } : item));
  expect(applyRecords(once, [said("c", "Rule three")], small, two.receipts).items.map((item) => item.text).sort()).toEqual(["Rule one", "Rule three"]);
  const stuck = applyRecords(own.concat(addAgreement([], "Keep it short", "global", "2026-01-01")), [said("d", "Rule four")], small, []);
  expect(stuck.items).toHaveLength(2);
  expect(stuck.notes[0]).toContain("no room");
  expect(stuck.refused.map((item) => item.text)).toEqual(["Rule four"]);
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
  const flagged = applyRecords(own, [said("1", "Rule"), ...breaks("Rule", "2", "3", "4")], policy, []);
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
  const payload = { entries: [{ conversation: "s1", rows: [{ kind: "user", message: "m1", origin: "person" }, { kind: "assistant", message: "m2" }] }] };
  const known = new Map([["0123456789", "Ask before a deploy"]]);
  expect(parseRecord({ action: "new", applies: "global", text: "  Ask   first ", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }, payload, known)).toMatchObject({ text: "Ask first" });
  // A field of the other action is dropped, not refused.
  const source = { sessionId: "s1", messageId: "m1" };
  expect(parseRecord({ action: "new", id: "ffffffffff", applies: "global", text: "Ask first", date: "2026-03-04", source }, payload, known)).toEqual({ action: "new", applies: "global", text: "Ask first", date: "2026-03-04", source });
  expect(parseRecord({ action: "reaffirm", id: "0123456789", applies: "project", date: "2026-03-04", source }, payload, known)).toEqual({ action: "reaffirm", id: "0123456789", date: "2026-03-04", source });
  for (const [value, said] of [
    [{ action: "new", applies: "global", text: "x", date: "2026-03-04", source: { sessionId: "s1", messageId: "m2" } }, "request of the person"],
    [{ action: "new", applies: "global", text: "x", date: "2026-02-30", source: { sessionId: "s1", messageId: "m1" } }, "date"],
    [{ action: "reaffirm", id: "ffffffffff", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }, "no agreement has the id"],
    [{ action: "new", id: "0123456789", applies: "global", text: "Ask first", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }, '"Ask before a deploy"'],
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
  made.fake.mode = "tui";
  made.fake.setSettings("memory", { facts: { debounceSettles: 1 }, reflection: { enabled: false } });
  await made.turn("you forgot the tests again");
  expect(readLedger(made.repo.read(agreementsPath)).items).toMatchObject([{ text: "Run the tests first", n: 0 }]);
  expect(made.repo.log("HEAD", ["-1"])[0]!.subject).toBe("chore(facts): count 1 agreement");
  await made.turn("you did it again");
  await made.turn("again no tests");
  await made.turn("how many times: tests, again");
  const [item] = readLedger(made.repo.read(agreementsPath)).items;
  expect(item).toMatchObject({ n: 3, status: "needs-human" });
  await made.turn("go on");
  await made.turn("and on");
  const told = made.fake.notes.filter(({ message }) => message.includes("An agreement needs you"));
  expect(told).toHaveLength(1);
  expect(told[0]!.message).toContain(`/agreements ack ${item!.id}`);
  const shown = compile(made.repo, made.repo.head()!, { maxEntriesPerDirectory: 40, maxBytes: 0 }).text;
  expect(shown).toContain("- [project] [agent] [recorded x3] NEEDS-HUMAN: Run the tests first");
  expect(shown).not.toContain("counted:");
  await made.fake.run("agreements", `ack ${item!.id}`);
  expect(readLedger(made.repo.read(agreementsPath)).items[0]).toMatchObject({ n: 0, status: "active" });
  expect(made.repo.log("HEAD", ["-1"])[0]!.trailers["Numaru-Writer"]).toBe("human-command");
});

const flagged = applyRecords([], [said("m1", "Ask before a deploy")], policy, []).items.map((item) => ({ ...item, n: 3, status: "needs-human" as const }));

test("a run nobody watches warns the agent and leaves the warning of the person for a session with a screen", async () => {
  // What a session without a terminal is started with; the engine says that it has a screen.
  process.env.NUMARU_THREAD_HOSTED = "1";
  const alone = world();
  delete (globalThis as Record<symbol, unknown>)[Symbol.for("numaru.thread.hosted")];
  const made = world();
  dispose = () => {
    alone.fake.dispose();
    made.fake.dispose();
  };
  for (const { fake, repo } of [alone, made]) {
    fake.setSettings("memory", { facts: { enabled: false }, reflection: { enabled: false } });
    repo.init(new Map([[agreementsPath, renderLedger(undefined, flagged)]]));
  }
  const asked = async ({ fake } = made) => JSON.stringify((await fake.fire("before_agent_start", { prompt: "go on", systemPrompt: "BASE" })).map((answer) => answer?.message));
  const warnings = () => made.fake.notes.filter(({ message }) => message.includes("Ask before a deploy"));
  const start = async (mode: typeof made.fake.mode, hasUI: boolean) => {
    Object.assign(made.fake, { mode, hasUI });
    await made.fake.fire("session_start", { reason: "startup" });
  };
  Object.assign(alone.fake, { mode: "rpc", hasUI: true });
  expect(await asked(alone)).toContain("NEEDS-HUMAN");
  expect(alone.fake.notes).toEqual([]);
  expect(existsSync(join(alone.repo.runtime, "agreements-flagged.json"))).toBe(false);
  for (const [mode, hasUI] of [["print", false], ["json", true], ["rpc", false]] as const) {
    await start(mode, hasUI);
    expect(await asked()).toContain("NEEDS-HUMAN");
    expect(await asked()).not.toContain("NEEDS-HUMAN");
    expect(warnings()).toEqual([]);
  }
  await start("tui", true);
  expect(await asked()).toContain("NEEDS-HUMAN");
  expect(await asked()).not.toContain("NEEDS-HUMAN");
  expect(warnings()).toHaveLength(1);
  await start("tui", true);
  await asked();
  expect(warnings()).toHaveLength(1);
});

test("a reflection that lowers a count or rewords the person's rule keeps the rest of its work, not that", async () => {
  const own = addAgreement([], "Never push to main", "global", "2026-01-01");
  const counted = applyRecords(own, [said("1", "Rule"), ...breaks("Rule", "2", "3")], policy, []);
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
  expect(listed).toContain(`${id}  [project] [human] recorded x0`);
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

test("/agreements explain reads the committed record of one agreement, shows no rule and no receipt, and changes nothing", async () => {
  const made = world();
  dispose = () => made.fake.dispose();
  const counted = applyRecords(addAgreement([], "Never push to main", "global", "2026-01-01"), [said("m1", "Ask before a deploy"), ...breaks("Ask before a deploy", "m2")], policy, []);
  const ledger = renderLedger(undefined, counted.items, counted.receipts).replace("---\n", "---\nexpires: 2030-01-02\n");
  made.repo.init(new Map([[agreementsPath, ledger]]));
  const id = agreementId("Ask before a deploy");
  const head = made.repo.head();
  // Not committed: the answer is about what is.
  const changed = ledger.replace("n: 1", "n: 7");
  writeFileSync(join(made.repo.dir, agreementsPath), changed);
  const explain = async (args: string) => {
    await made.fake.run("agreements", `explain ${args}`);
    return made.fake.notes.at(-1)!;
  };

  const { message } = await explain(id);
  for (const part of ["the agent, which took it", "scope: project", "status: active", "recorded x1", "2030-01-02", "no permission", "not looked up"]) expect(message).toContain(part);
  expect((await explain(agreementId("Never push to main"))).message).toContain("written by: you");
  const known = (await explain(`${id} s1 m2`)).message;
  expect(known).toContain("a receipt for it is on record");
  expect(known).toContain("proves neither that you agreed nor that the rule was broken");
  expect((await explain(`${id} s1 m9`)).message).toContain("no receipt for it is on record");
  expect((await explain(`${id} m2 s1`)).message).toContain("no receipt for it is on record");
  for (const { message: shown } of made.fake.notes) {
    expect(shown).not.toContain("Ask before a deploy");
    expect(shown).not.toMatch(/[0-9a-f]{64}/);
  }
  expect(await explain("0123456789 s1 m2")).toMatchObject({ message: expect.stringContaining("No agreement has the id 0123456789 now") });
  for (const wrong of ["", `${id} s1`, `${id} s1 m2 more`, "Ask"]) expect(await explain(wrong)).toMatchObject({ type: "error", message: expect.stringContaining("explain <id> [<session-id> <message-id>]") });

  expect(made.repo.head()).toBe(head);
  expect(readFileSync(join(made.repo.dir, agreementsPath), "utf8")).toBe(changed);
});

test("/agreements explain finds the receipt of a dropped agreement", async () => {
  const made = world();
  dispose = () => made.fake.dispose();
  const counted = applyRecords([], [said("m1", "Ask before a deploy")], policy, []);
  made.repo.init(new Map([[agreementsPath, renderLedger(undefined, counted.items, counted.receipts)]]));
  const id = agreementId("Ask before a deploy");
  await made.fake.run("agreements", `drop ${id}`);
  await made.fake.run("agreements", `explain ${id} s1 m1`);
  const { message } = made.fake.notes.at(-1)!;
  expect(message).toContain(`No agreement has the id ${id} now`);
  expect(message).toContain("a receipt for it is on record");
});
