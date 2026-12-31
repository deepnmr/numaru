import { afterEach, expect, test } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { queueRefusals, rememberedRequests, tellRefusals } from "../../src/memory/agreement-notices.ts";
import { addAgreement, agreementsPath, readLedger, renderLedger, type Refusal } from "../../src/memory/agreements.ts";
import type { Payload } from "../../src/memory/facts.ts";
import { agreementsFile } from "../../src/memory/jobs.ts";
import { world } from "./support.ts";

let dispose = () => {};
afterEach(() => dispose());

const own = (rule: string) => addAgreement([], rule, "global", "2026-01-01");
const record = (repo: { runtime: string }) => JSON.parse(readFileSync(join(repo.runtime, "agreements-refused.json"), "utf8")) as { waiting: unknown[]; told: string[] };

test("a rule that finds the list full is told once, in the next session with a screen", async () => {
  const made = world({
    facts: (spec) => {
      const payload = JSON.parse(readFileSync(spec.input, "utf8")) as Payload;
      for (const entry of payload.entries)
        for (const row of entry.rows.filter((item) => item.kind === "user" && item.text?.startsWith("From now on")))
          appendFileSync(agreementsFile(spec.output), `${JSON.stringify({ action: "new", applies: "global", text: "Show the plan first", date: "2026-03-04", source: { sessionId: entry.conversation, messageId: row.message } })}\n`);
      return [];
    },
  });
  dispose = () => made.fake.dispose();
  made.fake.setSettings("memory", { facts: { debounceSettles: 1 }, reflection: { enabled: false }, agreements: { maxItems: 1 } });
  const ledger = renderLedger(undefined, own("Never push to main"));
  made.repo.init(new Map([[agreementsPath, ledger]]));
  const told = () => made.fake.notes.filter(({ message }) => message.includes("Show the plan first"));

  // `nmr -p` reads the same conversations and must leave the notice alone.
  made.fake.mode = "print";
  await made.turn("From now on show me the plan first");
  await made.turn("From now on, the plan first, please");
  await made.turn("go on");
  expect(made.repo.read(agreementsPath)).toBe(ledger);
  expect(told()).toEqual([]);
  expect(record(made.repo).waiting).toHaveLength(1);

  made.fake.mode = "tui";
  await made.turn("go on");
  await made.turn("and on");
  expect(told()).toHaveLength(1);
  const [{ message, type }] = told() as [(typeof made.fake.notes)[number]];
  expect(type).toBe("warning");
  for (const part of ['"Show the plan first"', "(1)", "/agreements shows", "/agreements drop <id>"]) expect(message).toContain(part);
  expect(message.split("\n")).toHaveLength(2);
  // A new request for the same rule is told again.
  await made.turn("From now on the plan comes first, I said");
  await made.turn("go on");
  expect(told()).toHaveLength(2);
});

test("a request that was told stays told when its batch runs again, as far as 256 requests back", () => {
  const { fake, repo } = world();
  dispose = () => fake.dispose();
  repo.init(new Map());
  const notices: string[] = [];
  const tell = (items = own("Something else")) => tellRefusals(repo, items, (notice) => void notices.push(notice));
  const refusal = (key: string, text = "Show the plan first"): Refusal => ({ key, text });
  tell();
  expect(notices).toEqual([]);

  queueRefusals(repo, [refusal("a"), refusal("b", "show the plan first."), refusal("c", "Keep it short")], 64);
  tell();
  expect(notices).toHaveLength(1);
  expect(notices[0]!.split("\n")).toHaveLength(3);
  queueRefusals(repo, [refusal("a"), refusal("b")], 64);
  tell();
  expect(notices).toHaveLength(1);

  // What found its place in the meantime is no news.
  queueRefusals(repo, [refusal("d")], 64);
  tell(own("Show the plan first"));
  expect(notices).toHaveLength(1);
  expect(record(repo).waiting).toEqual([]);

  queueRefusals(repo, Array.from({ length: rememberedRequests }, (_, i) => refusal(`more ${i}`)), 64);
  tell();
  expect(record(repo).told).toHaveLength(256);
  expect(record(repo).told).not.toContain("a");
});

test("a refused rule that holds a secret waits and is told without it", () => {
  const { fake, repo } = world();
  dispose = () => fake.dispose();
  repo.init(new Map());
  const secret = `ghp_${"a1B2".repeat(9)}`;
  queueRefusals(repo, [{ key: "a", text: `Always log in with ${secret}` }], 64);
  expect(JSON.stringify(record(repo))).not.toContain(secret);
  let notice = "";
  tellRefusals(repo, readLedger(undefined).items, (text) => (notice = text));
  expect(notice).toContain("Always log in with");
  expect(notice).not.toContain(secret);
});
