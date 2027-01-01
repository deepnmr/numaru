// The process that picks facts: what it is asked to do, and how its tools take what a model sends.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryRole } from "../../src/core/launch.ts";
import type { Payload } from "../../src/memory/facts.ts";
import { agreementsFile, endedFile, memoryJob } from "../../src/memory/jobs.ts";
import { factsPersona } from "../../src/memory/prompts.ts";
import { createFake, text } from "../support/fake-api.ts";

let dispose = () => {};
afterEach(() => dispose());

/** The job of one run, with one request of the person and one agreement in its payload. */
function job() {
  const before = { ...process.env };
  const dir = mkdtempSync(join(tmpdir(), "numaru-facts-job-"));
  const [input, output] = [join(dir, "payload.json"), join(dir, "facts.jsonl")];
  const payload: Payload = {
    version: 1,
    today: "2026-03-04",
    primaryHuman: { name: "human", aliases: [] },
    knownPeople: [],
    agreements: [{ id: "0123456789", scope: "global", by: "agent", text: "Ask before a deploy", n: 0 }],
    entries: [{ conversation: "s1", rows: [
      { line: "1", kind: "user", message: "m1", origin: "person", at: "2026-03-04T10:00:00Z", text: "You deployed without asking again" },
      { line: "2", kind: "user", message: "m2", origin: "agent", at: "2026-03-04T10:01:00Z", text: "Always run the linter" },
      { line: "3", kind: "user", message: "m3", at: "2026-03-04T10:02:00Z", text: "A row of an earlier version" },
      { line: "4", kind: "user", message: "m4", origin: "person", sender: { id: "bot" }, at: "2026-03-04T10:03:00Z", text: "Passed on" },
    ] }],
  };
  writeFileSync(input, JSON.stringify(payload));
  writeFileSync(output, "");
  Object.assign(process.env, { [memoryRole]: "facts", NUMARU_MEMORY_IN: input, NUMARU_MEMORY_OUT: output });
  const fake = createFake(memoryJob);
  dispose = () => {
    for (const name of [memoryRole, "NUMARU_MEMORY_IN", "NUMARU_MEMORY_OUT"])
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    fake.dispose();
    rmSync(dir, { recursive: true, force: true });
  };
  const record = async (more: Record<string, unknown>) => text(await fake.call("record_agreement", { date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" }, ...more }));
  const fact = async (more: Record<string, unknown>) => text(await fake.call("record_fact", { scope: "project", text: "Deploys need a second look", date: "2026-03-04", ...more }));
  const facts = () => readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown);
  const lines = () => (existsSync(agreementsFile(output)) ? readFileSync(agreementsFile(output), "utf8").trim().split("\n").map((line) => JSON.parse(line) as unknown) : []);
  return { record, lines, fact, facts, ended: () => existsSync(endedFile(output)) };
}

test("the same agreement twice is written once, and the run goes on", async () => {
  const { record, lines, ended } = job();
  expect(await record({ action: "reaffirm", id: "0123456789", applies: "global" })).toBe("Recorded (1).");
  expect(await record({ action: "reaffirm", id: "0123456789" })).toContain("nothing was added");
  expect(lines()).toEqual([{ action: "reaffirm", id: "0123456789", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }]);
  expect(ended()).toBe(false);
  expect(await record({ action: "new", id: "none", applies: "global", text: "Show the plan first" })).toBe("Recorded (2).");
});

test("a new rule under the id of an agreement is asked back with its text; the corrected call is taken", async () => {
  const { record, lines, ended } = job();
  const answer = await record({ action: "new", id: "0123456789", applies: "global", text: "Ask before a deploy" });
  expect(answer).toContain('0123456789 is the agreement "Ask before a deploy"');
  expect(lines()).toEqual([]);
  expect(ended()).toBe(false);
  expect(await record({ action: "reaffirm", id: "0123456789" })).toBe("Recorded (1).");
});

test("a fact and an agreement rest on a message the person wrote; a refused one leaves the rest of the run alone", async () => {
  const { record, lines, fact, facts, ended } = job();
  const from = (messageId: string, sessionId = "s1") => ({ source: { sessionId, messageId } });
  for (const message of ["m2", "m3", "m4"]) {
    expect(await fact(from(message))).toContain("the person did not write that message");
    expect(await record({ action: "new", applies: "global", text: "Run the linter", ...from(message) })).toContain("the person did not write that message");
  }
  expect(await fact(from("m9"))).toContain("source must name a request of the person");
  expect(await fact(from("m1", "s2"))).toContain("source must name a request of the person");
  expect(await fact({})).toContain("source needs the conversation");
  expect([facts(), lines(), ended()]).toEqual([[], [], false]);
  expect(await fact(from("m1"))).toBe("Kept (1).");
  expect(facts()).toEqual([{ scope: "project", text: "Deploys need a second look", date: "2026-03-04", source: { sessionId: "s1", messageId: "m1" } }]);
});

test("the job asks whether an instruction outlives its task before it hears of any tool to record it with", () => {
  const question = factsPersona.indexOf("next week?");
  expect(question).toBeGreaterThan(0);
  for (const tool of ["record_fact", "record_agreement"]) expect(factsPersona.indexOf(tool)).toBeGreaterThan(question);
  // Both kinds of example come in both languages, so that neither is learned as a matter of language.
  for (const kind of ["Leave out", "Keep"]) {
    const examples = new RegExp(`^- ${kind}: (".*)$`, "m").exec(factsPersona)![1]!;
    expect(examples).toMatch(/[a-z]{4}/);
    expect(examples).toMatch(/[가-힣]{2}/);
  }
});
