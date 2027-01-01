import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agreementDefaults, agreementsPath, readLedger } from "../../src/memory/agreements.ts";
import { extractFacts, FactsQueue, parseFact, planFacts, selectBatch, type Failure, type Range } from "../../src/memory/facts.ts";
import { Journal, shorten, type Row } from "../../src/memory/journal.ts";
import { agreementsFile, type JobResult } from "../../src/memory/jobs.ts";
import { addExplicit, findPerson, newPerson, parseCard, people } from "../../src/memory/people.ts";
import { seeds } from "../../src/memory/prompts.ts";
import { file, good, world } from "./support.ts";

let dispose = () => {};
afterEach(() => dispose());
function open(options?: Parameters<typeof world>[0]) {
  const made = world(options);
  dispose = () => made.fake.dispose();
  return made;
}
const limits = { enabled: true, maxEntries: 40, maxEntryChars: 200 };
const row = (id: string, text: string): Row => ({ kind: "user", origin: "person", text, at: "2026-01-01T00:00:00.000Z", line: `${id}:user`, message: id });
const range = (conversation: string, from: number, to: number, at = "2026-01-02T00:00:00.000Z"): Range => ({ conversation, from, to, at });

test("facts are extracted every fourth answer, each part of the conversation once, as one commit", async () => {
  const { fake, repo, seen, turn } = open({
    facts: () => [
      { scope: "project", text: "Releases need two approvals", date: "2026-03-04" },
      { scope: "person", person: { name: "Mina Park", aliases: ["mina"] }, text: "Owns the build", date: "2026-03-04" },
      { scope: "person", person: { name: "human", aliases: [] }, text: "Writes Korean", date: "2026-03-04" },
    ],
  });
  for (const text of ["one", "two", "three"]) await turn(text);
  expect(seen.facts).toHaveLength(0);
  await turn("four");
  expect(seen.facts).toHaveLength(1);
  expect(repo.read("notes/facts/2026-03.md")).toContain("- [2026-03-04] Releases need two approvals\n");
  expect(repo.read("people/mina-park/card.md")).toContain('kind: person\naliases: ["mina"]');
  expect(repo.read("people/mina-park/observations.md")).toContain("## Explicit\n\n- [2026-03-04] Owns the build\n");
  expect(repo.read("people/human/observations.md")).toContain("Writes Korean");
  expect(repo.log("HEAD", ["-1"])[0]).toMatchObject({ subject: "chore(facts): keep 3 facts", trailers: { "Numaru-Writer": "facts" } });
  const queue = new FactsQueue(repo);
  expect(queue.pending()).toEqual([]);
  // The copy of the conversation is gone, and the same words are not sent again.
  expect(existsSync(seen.facts[0]!.input)).toBe(false);
  await turn("five");
  expect(queue.pending()).toHaveLength(1);
  expect(queue.pending()[0]!.from).toBe(8);
  expect(fake.notes).toEqual([]);
});

test("the end of a session keeps what is left for the next one, which starts with it", async () => {
  const { fake, repo, seen, turn } = open();
  await turn("one");
  await fake.fire("session_shutdown", { reason: "quit" });
  expect(seen.facts).toHaveLength(0);
  expect(new FactsQueue(repo).pending()).toHaveLength(1);
  await fake.fire("session_start", { reason: "startup" });
  await turn("two");
  expect(seen.facts).toHaveLength(1);
});

test("a session nobody typed in, one without a screen and memory, and a switched-off setting start nothing", async () => {
  const { fake, repo, seen, turn } = open();
  await fake.fire("agent_settled", { aborted: false });
  expect(existsSync(repo.runtime)).toBe(false);
  fake.hasUI = false;
  for (const text of ["a", "b", "c", "d", "e"]) await turn(text);
  expect(existsSync(repo.root)).toBe(false);
  fake.hasUI = true;
  fake.setSettings("memory", { facts: { enabled: false } });
  for (const text of ["a", "b", "c", "d", "e"]) await turn(text);
  expect(seen.facts).toHaveLength(0);
});

test("the model comes from the person's choice only", async () => {
  const { fake, seen, turn } = open();
  fake.models = [{ provider: "fake", id: "main" }, { provider: "fake", id: "small" }];
  fake.setSettings("memory", { facts: { debounceSettles: 1, model: "fake/small" } });
  await turn("one");
  expect(seen.facts[0]!.model).toEqual({ provider: "fake", id: "small" });
  fake.setSettings("memory", { facts: { debounceSettles: 1, model: "gone/model" } });
  await turn("two");
  expect(seen.facts).toHaveLength(1);
  fake.setSettings("memory", { facts: { debounceSettles: 1 } });
  await turn("three");
  expect(seen.facts[1]!.model).toEqual({ provider: "fake", id: "main" });
});

test("a failing batch waits 1, 5, 30 and 120 minutes, stops after the fifth time, and only the person starts it again", () => {
  const { repo } = open();
  const queue = new FactsQueue(repo);
  const one = [range("c", 0, 4)];
  const waits: (number | undefined)[] = [];
  for (let i = 0; i < 6; i++) {
    queue.failed(one, `run-${i}`, "child_exit", "boom\nmore", 1_000_000);
    // The same run is not counted twice.
    queue.failed(one, `run-${i}`, "child_exit", "boom", 1_000_000);
    const [failure] = queue.failures();
    waits.push(failure!.nextAt === undefined ? undefined : (Date.parse(failure!.nextAt) - 1_000_000) / 60_000);
  }
  expect(waits).toEqual([1, 5, 30, 120, undefined, undefined]);
  expect(queue.failures()[0]).toMatchObject({ state: "parked", streak: 6, detail: "boom more" });
  expect(queue.retry("other")).toBe(0);
  expect(queue.retry("c")).toBe(1);
  expect(queue.failures()).toEqual([]);
  queue.failed(one, "x", "secret", "", 0);
  expect(queue.failures()[0]!.state).toBe("parked");
  writeFileSync(join(queue.dir, "failures.json"), '{"entries":[{"conversation":1}]}');
  expect(() => queue.failures()).toThrow("damaged");
});

test("parts of a conversation go in order; one that has to wait holds back the later ones", () => {
  const now = Date.parse("2026-01-03T00:00:00.000Z");
  const envelope = { version: 1 as const, today: "2026-01-03", primaryHuman: { name: "human", aliases: [] }, knownPeople: [] };
  const queue = [range("new", 0, 1, "2026-01-02T23:00:00.000Z"), range("old", 0, 1, "2026-01-01T00:00:00.000Z"), range("mid", 0, 1, "2026-01-02T12:00:00.000Z"), range("mid", 1, 2, "2026-01-02T13:00:00.000Z")];
  const small = () => [row("m", "text")];
  const names = (ranges: Range[]) => ranges.map((item) => `${item.conversation}${item.to}`);
  expect(names(selectBatch(queue, [], small, envelope, now).ranges)).toEqual(["old1", "new1", "mid1", "mid2"]);
  const waiting = { conversation: "mid", to: 1, state: "backoff", nextAt: "2026-01-03T00:00:01.000Z" } as Failure;
  expect(names(selectBatch(queue, [waiting], small, envelope, now).ranges)).toEqual(["old1", "new1"]);
  expect(names(selectBatch(queue, [waiting], small, envelope, now + 1000).ranges)).toContain("mid1");
  // One that stopped for good would otherwise hold back its conversation for ever.
  expect(names(selectBatch(queue, [{ ...waiting, state: "parked" }], small, envelope, now).ranges)).toEqual(["old1", "new1", "mid2"]);
  const large = (item: Range) => [row("m", "x".repeat(item.conversation === "mid" && item.to === 1 ? 140_000 : 70_000))];
  const picked = selectBatch(queue, [], large, envelope, now);
  expect([names(picked.ranges), names(picked.tooLarge)]).toEqual([["old1"], ["mid1"]]);
  const crowd = { ...envelope, knownPeople: Array.from({ length: 5000 }, () => ({ name: "n".repeat(30), aliases: [] })) };
  expect(selectBatch(queue, [], small, crowd, now).envelopeTooLarge).toBe(true);
});

test("a job that fails, is cut off or cannot write leaves the queue as it was; the next model is tried when one is blocked", async () => {
  const { repo } = open();
  repo.init(seeds());
  const journal = new Journal(repo.runtime, "c");
  journal.add([row("a", "hello"), row("b", "again")]);
  const queue = new FactsQueue(repo);
  queue.add(journal);
  const used: (string | undefined)[] = [];
  const results: JobResult[] = [{ code: 1, timedOut: false, stderr: "Error: 429 rate limit", blocked: true }, { code: 1, timedOut: false, stderr: "TypeError: broken", blocked: false }];
  const run = (signal = new AbortController().signal) =>
    extractFacts({
      repo,
      prepare: () => {},
      models: () => [{ provider: "p", id: "one" }, { provider: "p", id: "two" }, { provider: "p", id: "three" }],
      people: () => limits,
      signal,
      run: async (spec) => {
        used.push(spec.model?.id);
        const result = results.shift() ?? good;
        if (result === good) writeFileSync(spec.output, `${JSON.stringify({ scope: "project", text: "Kept", date: "2026-01-01", source: { sessionId: "c", messageId: "a" } })}\n`);
        return result;
      },
    });
  expect(await run()).toBe("failed");
  expect(used).toEqual(["one", "two"]);
  expect(queue.failures()[0]).toMatchObject({ reason: "child_exit", detail: "TypeError: broken" });
  expect(queue.pending()).toHaveLength(1);
  expect(await run()).toBe("empty");
  queue.retry();
  writeFileSync(join(repo.dir, "notes.txt"), "uncommitted");
  expect(await run()).toBe("failed");
  expect(queue.failures()[0]!.reason).toBe("dirty");
  repo.run(["clean", "-fdq"]);
  queue.retry();
  // Another session holds the queue, then dies.
  expect(queue.claim("lost", queue.pending())).toBe(true);
  expect(await run()).toBe("busy");
  writeFileSync(join(queue.dir, "running.json"), JSON.stringify({ run: "lost", pid: 2 ** 30, until: Date.now() + 1e6, ranges: queue.pending() }));
  expect(await run()).toBe("empty");
  expect(queue.failures()[0]!.reason).toBe("interrupted");
  queue.retry();
  const stop = new AbortController();
  stop.abort();
  expect(await run(stop.signal)).toBe("empty");
  expect(await run()).toBe("committed");
  expect([queue.pending(), queue.failures()]).toEqual([[], []]);
});

test("a record that rests on words of a program costs itself, not the batch", async () => {
  const { repo } = open();
  repo.init(seeds());
  const journal = new Journal(repo.runtime, "c");
  const { origin: _origin, ...old } = row("old", "from an earlier version");
  journal.add([row("a", "hello"), { ...row("b", "skill text"), origin: "agent" }, old]);
  const queue = new FactsQueue(repo);
  queue.add(journal);
  const source = (messageId: string) => ({ source: { sessionId: "c", messageId } });
  const outcome = await extractFacts({
    repo,
    prepare: () => {},
    models: () => [],
    people: () => limits,
    agreements: () => ({ ...agreementDefaults, enabled: true }),
    signal: new AbortController().signal,
    run: async ({ output }) => {
      const put = (path: string, items: object[]) => writeFileSync(path, items.map((item) => `${JSON.stringify(item)}\n`).join(""));
      const fact = { scope: "project", date: "2026-01-01" };
      put(output, [{ ...fact, text: "By a program", ...source("b") }, { ...fact, text: "Of old", ...source("old") }, { ...fact, text: "Without a source" }, { ...fact, text: "By the person", ...source("a") }]);
      const rule = { action: "new", applies: "global", date: "2026-01-01" };
      put(agreementsFile(output), [{ ...rule, text: "Rule of a program", ...source("b") }, { ...rule, text: "Rule of the person", ...source("a") }]);
      return good;
    },
  });
  expect(outcome).toBe("committed");
  expect(repo.read("notes/facts/2026-01.md")).toEndWith("---\n- [2026-01-01] By the person\n");
  expect(readLedger(repo.read(agreementsPath)).items.map(({ text }) => text)).toEqual(["Rule of the person"]);
  expect([queue.pending(), queue.failures()]).toEqual([[], []]);
});

test("a record needs a real date, a text and the right person fields", () => {
  const fact = { scope: "project", text: " a  b ", date: "2026-02-28" };
  expect(parseFact(fact)).toEqual({ scope: "project", text: "a b", date: "2026-02-28" });
  for (const bad of [null, { ...fact, text: " " }, { ...fact, date: "2026-02-30" }, { ...fact, date: "today" }, { ...fact, scope: "x" }, { ...fact, person: {} }, { ...fact, scope: "person" }, { ...fact, scope: "person", person: { name: "A", aliases: [1] } }, { ...fact, text: ["pass", "word=abcdef123"].join("") }])
    expect(() => parseFact(bad)).toThrow();
});

test("people are found by any of their names, and repeated statements are counted", () => {
  const { repo } = open();
  repo.init(seeds());
  repo.write(
    () =>
      new Map([
        ["people/kim/card.md", '---\ndescription: Person - Kim\nkind: person\naliases: ["Jimin Kim"]\n---\nRELATIONSHIP: works with: Lee\n'],
        ["people/kim-2/card.md", '---\ndescription: Person - Kim\nkind: person\naliases: ["Kim Younger"]\n---\n'],
        ["people/kim/observations.md", file("Observations - Kim", "## Explicit\n\n- [2026-01-01] Likes tea. <!-- src: m1; n=2 -->\n\n## Inductive\n\n- [2026-01-02] Early riser <!-- pattern: habit; confidence: low -->\n")],
      ]),
    "seed",
  );
  const known = people(repo);
  expect(findPerson(known, ["KIM"])?.slug).toBe("kim");
  expect(findPerson(known, ["kim younger"])?.slug).toBe("kim-2");
  expect(findPerson(known, ["Kim", "kim younger"])?.slug).toBe("kim-2");
  expect(newPerson(known, "Kim", []).slug).toBe("kim-3");
  expect(newPerson(known, "Human", []).slug).toBe("human-2");
  const changes = planFacts(
    repo,
    [
      { scope: "person", person: { name: "Jimin Kim", aliases: [] }, text: "likes  TEA", date: "2026-02-01" },
      { scope: "person", person: { name: "Jimin Kim", aliases: [] }, text: "Moved to Busan", date: "2026-02-01" },
    ],
    limits,
  );
  expect([...changes.keys()]).toEqual(["people/kim/observations.md"]);
  expect(changes.get("people/kim/observations.md")).toContain(
    "- [2026-02-01] Likes tea. <!-- src: m1; n=3 -->\n- [2026-02-01] Moved to Busan\n\n## Inductive\n\n- [2026-01-02] Early riser <!-- pattern: habit; confidence: low -->\n",
  );
  // Without records about people, everything goes to the monthly file.
  expect([...planFacts(repo, [{ scope: "person", person: { name: "New", aliases: [] }, text: "x", date: "2026-02-01" }], { ...limits, enabled: false }).keys()]).toEqual(["notes/facts/2026-02.md"]);
  expect(addExplicit("IDENTITY: x\n", [{ date: "2026-01-01", text: "a" }])).toBe("IDENTITY: x\n\n## Explicit\n\n- [2026-01-01] a\n");
});

test("cards report lines that break their form and keep reading", () => {
  const card = parseCard("IDENTITY: Kim\nHABIT: sleeps\nATTRIBUTE:\nATTRIBUTE: long line here\n## Other\nfree\n## Deductive\n- [2026-01-01] a", { maxEntries: 1, maxEntryChars: 10 });
  expect(card.lines).toHaveLength(2);
  expect(card.problems).toHaveLength(6);
  expect(card.observations.Deductive).toHaveLength(1);
});

test("the journal holds masked, shortened rows of the current branch only", async () => {
  const { fake, repo, turn } = open();
  const { append } = await import("./support.ts");
  await turn(`my key is ${["gh", "p_", "a".repeat(36)].join("")}`);
  const at = new Date().toISOString();
  const say = (id: string, parentId: string, message: unknown) => append(fake, { type: "message", id, parentId, timestamp: at, message });
  say("off", "m1", { role: "user", content: "another branch" });
  say("call", "m2", { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "toolCall", id: "t1", name: "bash", arguments: { command: "x".repeat(400) } }] });
  say("res", "call", { role: "toolResult", toolCallId: "t1", isError: true, content: [{ type: "text", text: "y".repeat(5000) }] });
  await fake.fire("agent_settled", { aborted: false });
  const rows = new Journal(repo.runtime, "session-1").rows();
  expect(rows.map((item) => item.kind)).toEqual(["user", "assistant", "reasoning", "tool_call"]);
  expect(rows[0]!.text).toContain("[masked:github-token]");
  expect(rows[3]).toMatchObject({ name: "bash", ok: false });
  expect([rows[3]!.arguments!.length, rows[3]!.result]).toEqual([300, shorten("y".repeat(5000))]);
  expect(readFileSync(join(repo.runtime, "transcripts/session-1/transcript.jsonl"), "utf8")).not.toContain("another branch");
});

test("an extraction that the end of the session stops is not a failure and leaves nothing behind", async () => {
  const { repo } = open();
  repo.init(seeds());
  const journal = new Journal(repo.runtime, "c");
  journal.add([row("a", "hello")]);
  const queue = new FactsQueue(repo);
  queue.add(journal);
  const stop = new AbortController();
  const outcome = extractFacts({
    repo,
    prepare: () => {},
    models: () => [],
    people: () => limits,
    signal: stop.signal,
    run: ({ signal }) => new Promise((done) => signal.addEventListener("abort", () => done({ ...good, code: null }))),
  });
  expect(existsSync(join(queue.dir, "running.json"))).toBe(true);
  stop.abort();
  expect(existsSync(join(queue.dir, "running.json"))).toBe(false);
  expect(await outcome).toBe("skipped");
  expect([queue.failures().length, queue.pending().length]).toEqual([0, 1]);
});

test("a run that cannot even make its folder gives the queue back, and the next one works", async () => {
  const { repo } = open();
  repo.init(seeds());
  const journal = new Journal(repo.runtime, "c");
  journal.add([row("a", "hello")]);
  const queue = new FactsQueue(repo);
  queue.add(journal);
  const blocker = join(queue.dir, "runs");
  writeFileSync(blocker, "a file where the folder belongs");
  const run = () => extractFacts({ repo, prepare: () => {}, models: () => [], people: () => limits, signal: new AbortController().signal, run: async () => good });
  expect(await run()).toBe("failed");
  expect(existsSync(join(queue.dir, "running.json"))).toBe(false);
  expect(queue.failures()).toMatchObject([{ reason: "other", state: "backoff", streak: 1 }]);
  expect(queue.pending()).toHaveLength(1);
  rmSync(blocker);
  queue.retry();
  expect(await run()).toBe("none");
  expect(queue.pending()).toEqual([]);
});
