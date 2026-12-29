import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inheritedFlags } from "../../src/core/launch.ts";
import { birthOf } from "../../src/core/process.ts";
import { continueNote, lastMessage, silence } from "../../src/workers/index.ts";
import { text } from "../support/fake-api.ts";
import { settled, world } from "./support.ts";

let current: ReturnType<typeof world> | undefined;
afterEach(() => current?.fake.dispose());
const open = () => (current = world());
const job = { owner: "test:1", title: "Job", prompt: "do it" };

test("a worker gets its prompt, its agent and never more tools than the session, and none that lead others", async () => {
  const { service, played, last } = open();
  const { id } = service.start(job);
  service.start({ ...job, agent: "explore" });
  await settled();
  expect(played[0]!.said).toEqual(["do it"]);
  expect(played[0]!.options.tools).toEqual(["read", "bash", "edit", "write", "web_search"]);
  expect(last().options.tools.toSorted()).toEqual(["find", "grep", "ls", "read", "web_search"]);
  expect(readFileSync(played[0]!.options.instructions!, "utf8")).toContain("Complete the assigned work");
  played[0]!.answer("done it");
  expect(service.get(id)).toMatchObject({ state: "completed", text: "done it", epoch: 1 });
  expect(played[0]!.closed).toBe(true);
  expect(() => service.start({ ...job, agent: "nobody" })).toThrow("Known agents");
  expect(() => service.start({ ...job, cwd: "/" })).toThrow("project folder");
});

test("a finished worker goes on with its saved session; a cancelled one does not", async () => {
  const { service, played, last } = open();
  const { id } = service.start(job);
  expect(service.send(id, "and this")).toBe("queued");
  await settled();
  expect(last().said).toEqual(["do it", "and this"]);
  expect(service.send(id, "also")).toBe("steer");
  last().answer("one");
  expect(service.send(id, "more")).toBe("revive");
  expect(played).toHaveLength(2);
  expect(last().options.sessionFile).toEndWith("session.jsonl");
  expect(last().said).toEqual(["more"]);
  last().answer("two");
  expect(service.get(id)).toMatchObject({ state: "completed", text: "two", epoch: 2 });
  const other = service.start(job).id;
  await settled();
  expect(service.cancel(other, "no")).toBe(true);
  expect(service.cancel(other)).toBe(false);
  expect(() => service.send(other, "x")).toThrow("cancelled");
});

test("the limits put workers in line, by model and in all", async () => {
  const { fake, service, played } = open();
  fake.models = ["a", "b"].map((id) => ({ provider: "fake", id }));
  fake.setSettings("models", { categories: { quick: ["fake/a"], deep: ["fake/b"] } });
  fake.setSettings("workers", { perModel: 2, total: 3 });
  const ids = ["quick", "quick", "quick", "deep", "deep"].map((category) => service.start({ ...job, category }).id);
  await settled();
  const states = () => ids.map((id) => service.get(id)!.state);
  expect(states()).toEqual(["running", "running", "queued", "running", "queued"]);
  played[0]!.answer("x");
  expect(states()).toEqual(["completed", "running", "running", "running", "queued"]);
});

test("a level goes along and on to the next models, a refused login closes its provider, and a request too large for the first model moves on", async () => {
  const { fake, service, last } = open();
  fake.models = ["a", "b"].map((id) => ({ provider: "fake", id })).concat({ provider: "other", id: "c" });
  fake.setSettings("models", { categories: { default: ["fake/a:high", "fake/b", "other/c"] } });
  service.start(job);
  await settled();
  expect(last().options.model).toEqual({ provider: "fake", id: "a", level: "high" });
  last().fail("prompt is too long: 9 tokens > 8 maximum");
  expect(last().options.model).toEqual({ provider: "fake", id: "b", level: "high" });
  last().fail("model_not_found");
  expect(last().options.model).toEqual({ provider: "other", id: "c", level: "high" });
  service.start(job);
  await settled();
  last().fail("401 Unauthorized");
  expect(last().options.model).toEqual({ provider: "other", id: "c", level: "high" });
});

test("the next model takes over when the first cannot answer at all, but not after work was done", async () => {
  const { fake, service, played, last } = open();
  fake.models = ["a", "b"].map((id) => ({ provider: "fake", id }));
  fake.setSettings("models", { categories: { default: ["fake/gone", "fake/a", "fake/b"] } });
  const { id } = service.start(job);
  await settled();
  expect(last().options.model).toEqual({ provider: "fake", id: "a" });
  last().fail("429 too many requests");
  expect(last().options.model).toEqual({ provider: "fake", id: "b" });
  expect(last().said).toEqual(["do it"]);
  last().options.on({ kind: "activity", tool: "bash", line: undefined });
  last().fail("429 too many requests");
  expect(played).toHaveLength(2);
  expect(service.get(id)).toMatchObject({ state: "failed", error: "429 too many requests" });
  fake.setSettings("models", { categories: { default: ["fake/gone"] } });
  expect(() => service.start(job)).toThrow("fake/gone");
});

test("after a restart a cut-off worker is told to go on, a finished one is only read, one without a session is new", async () => {
  const { service, last } = open();
  const cut = service.start(job).id;
  await settled();
  service.suspend("test:");
  expect(last().closed).toBe(true);
  expect(service.resume(cut)).toBe("running");
  expect(last().said).toEqual([continueNote]);
  service.suspend("test:");
  // The answer was written, but the news of it was lost with the process.
  writeFileSync(last().options.sessionFile!, `${JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "late" }] } })}\n{"type":"mess`, { flag: "a" });
  expect(service.resume(cut)).toBe("ended");
  expect(service.get(cut)).toMatchObject({ state: "completed", text: "late" });
  const fresh = service.start(job).id;
  service.suspend("test:");
  expect(service.resume(fresh)).toBe("never_started");
  expect(service.get("w-../../etc")).toBeUndefined();
});

test("a crash is a failure, and questions of a worker reach the user only when there is one", async () => {
  const { fake, service, last } = open();
  const { id } = service.start(job);
  await settled();
  const ask = () => last().options.dialog({ method: "confirm", title: "Run rm?", message: "", options: [] });
  expect(await ask()).toBeUndefined();
  fake.hasUI = true;
  fake.answers.confirm = true;
  expect(await ask()).toBe(true);
  last().crash();
  expect(service.get(id)).toMatchObject({ state: "failed", error: "killed" });
});

test("the last message of a long file is found, and a missing file has none", () => {
  const { cwd } = open();
  const file = join(cwd, "s.jsonl");
  expect(existsSync(file)).toBe(false);
  expect(lastMessage(file)).toBeUndefined();
  writeFileSync(file, `${JSON.stringify({ type: "message", message: { role: "user" } })}\n${JSON.stringify({ type: "custom", data: "x".repeat(600_000) })}\n`);
  expect(lastMessage(file)).toEqual({ role: "user" });
});

test("a worker process inherits the limits of this one, not its prompt", () => {
  const argv = ["node", "nmr", "--approve", "-xt", "bash", "--agent-dir=/a/b", "--model", "x/y", "--no-mcp", "--", "--offline"];
  expect(inheritedFlags(["node", "nmr", "--yolo"])).toEqual(["--yolo"]);
  expect(inheritedFlags(argv)).toEqual(["--approve", "-xt", "bash", "--agent-dir", "/a/b", "--no-mcp"]);
});

test("a trust given on the command line goes only to a worker in the same folder", () => {
  const argv = ["node", "nmr", "-a", "--no-mcp"];
  expect(inheritedFlags(argv, process.cwd())).toEqual(["-a", "--no-mcp"]);
  const below = join(process.cwd(), "test");
  expect(inheritedFlags(argv, below)).toEqual(["--no-mcp"]);
});

test("a worker gets the text set for its agent; a chain with nothing connected says what to fix", async () => {
  const { fake, service, played } = open();
  fake.setSettings("delegate", { agentInstructions: { worker: "WORKER EXTRA" } });
  service.start(job);
  await settled();
  expect(readFileSync(played[0]!.options.instructions!, "utf8")).toContain("WORKER EXTRA");
  fake.setSettings("models", { categories: { deep: ["gone/model"] } });
  expect(() => service.start({ ...job, category: "deep" })).toThrow(/Not connected in this session: gone\..*models\.categories\.deep/);
});

test("a team member keeps the tools of its agent; a graph node may use what the session has", async () => {
  const { service, played } = open();
  service.start({ ...job, owner: "team:t:alice", tools: ["task_send"] });
  service.start({ ...job, owner: "graph:r:n" });
  await settled();
  expect(played[0]!.options.tools.toSorted()).toEqual(["bash", "edit", "read", "task_send", "write"]);
  expect(played[1]!.options.tools).toContain("web_search");
});

test("a worker of another session is neither read nor stopped nor written, until its work moves here", async () => {
  const { fake, service, last } = open();
  const { id } = service.start(job);
  await settled();
  const file = join(fake.home, ".numaru", "workers", id, "record.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  expect(saved()).toMatchObject({ session: "session-1", holder: process.pid });
  service.suspend("");
  expect(saved().holder).toBeUndefined();
  const foreign = JSON.stringify({ ...saved(), session: "session-2" });
  writeFileSync(file, foreign);
  expect(service.get(id)).toBeUndefined();
  expect(service.cancel(id)).toBe(false);
  expect(() => service.send(id, "x")).toThrow("Unknown worker");
  service.release(id);
  service.suspend("");
  expect(readFileSync(file, "utf8")).toBe(foreign);
  service.claim(id);
  expect(saved().session).toBe("session-1");
  expect(service.resume(id)).toBe("running");
  expect(last().said).toEqual([continueNote]);
});

test("a worker that another window carries is not reported as cancelled; one whose carrier is gone is", async () => {
  const { fake, service } = open();
  const { id } = service.start(job);
  await settled();
  service.suspend("");
  const file = join(fake.home, ".numaru", "workers", id, "record.json");
  const record = JSON.parse(readFileSync(file, "utf8"));
  const other = process.ppid;
  writeFileSync(file, JSON.stringify({ ...record, holder: other, holderMark: `${other} ${birthOf(other)}` }));
  expect(service.cancel(id)).toBe(false);
  service.release(id);
  expect(service.get(id)!.state).toBe("running");
  expect(() => service.send(id, "x")).toThrow("carried by no process");
  const shown = await fake.call("task_cancel", { id });
  expect(text(shown)).toContain("another window");
  // The same number, but a process that began at another time.
  writeFileSync(file, JSON.stringify({ ...record, holder: other, holderMark: `${other} ${birthOf(process.pid)}0` }));
  expect(text(await fake.call("task_cancel", { id }))).toContain("Worker cancelled");
  expect(service.get(id)!.state).toBe("cancelled");
});

test("task_output shows the workers of this session only, and none whose record does not say whose it is", async () => {
  const { fake, service, last } = open();
  const { id } = service.start(job);
  await settled();
  last().answer("private words");
  expect(text(await fake.call("task_output", { id }))).toContain("private words");
  service.suspend("");
  const file = join(fake.home, ".numaru", "workers", id, "record.json");
  const { session: _session, ...record } = JSON.parse(readFileSync(file, "utf8"));
  // The mark of the entry in memory is gone only in another process, so a second world reads the file.
  const second = world();
  try {
    const copy = join(second.fake.home, ".numaru", "workers", id);
    mkdirSync(copy, { recursive: true, mode: 0o700 });
    for (const [value, told] of [[{ ...record, session: "session-2" }, false], [record, false], [{ ...record, session: "session-1" }, true]] as const) {
      writeFileSync(join(copy, "record.json"), JSON.stringify(value));
      for (const name of ["task_output", "task_cancel"]) {
        const answer = text(await second.fake.call(name, { id }));
        expect([told, answer.includes("private words") || answer.includes("already finished")]).toEqual([told, told]);
      }
    }
  } finally {
    second.fake.dispose();
  }
});

test("a worker passes over a provider whose account limit is spent, and after a second unclear limit there", async () => {
  const chain = () => {
    const opened = open();
    opened.fake.models = ["alpha", "beta", "gamma"].map((id) => ({ provider: "fake", id })).concat({ provider: "other", id: "delta" });
    opened.fake.setSettings("models", { categories: { default: ["fake/alpha", "fake/beta", "fake/gamma", "other/delta"] } });
    return opened;
  };
  const { service, last, played } = chain();
  service.start(job);
  await settled();
  last().fail("insufficient_quota: the organization is out of credits");
  expect(last().options.model).toEqual({ provider: "other", id: "delta" });
  // The next worker of the session knows it already.
  service.start(job);
  await settled();
  expect(last().options.model).toEqual({ provider: "other", id: "delta" });
  expect(played).toHaveLength(3);
  current?.fake.dispose();
  // What one worker finds also moves another that is at work on the same chain.
  const pair = chain();
  pair.service.start(job);
  pair.service.start(job);
  await settled();
  const [one, two] = pair.played;
  one!.fail("insufficient_quota: the organization is out of credits");
  two!.fail("429 usage limit of model alpha reached");
  expect(pair.played.slice(2).map((worker) => worker.options.model)).toEqual([{ provider: "other", id: "delta" }, { provider: "other", id: "delta" }]);
  current?.fake.dispose();
  const fresh = chain();
  fresh.service.start(job);
  await settled();
  fresh.last().fail("429 usage limit reached");
  expect(fresh.last().options.model).toEqual({ provider: "fake", id: "beta" });
  fresh.last().fail("429 usage limit reached");
  expect(fresh.last().options.model).toEqual({ provider: "other", id: "delta" });
});

test("the waiting session hears of a worker that has been silent for long, and of one that waits for an answer", async () => {
  const kept = { ...silence };
  Object.assign(silence, { ms: 40, everyMs: 10 });
  try {
    const { fake, service, last } = open();
    await fake.fire("session_start", { reason: "startup" });
    service.start(job);
    await settled();
    const notices = () => fake.sent.filter((item) => item.type === "worker-notice").map((item) => item.text);
    expect(notices()).toEqual([]);
    await new Promise((done) => setTimeout(done, 120));
    expect(notices()).toEqual([expect.stringContaining("has shown no sign of work")]);
    fake.hasUI = true;
    await last().options.dialog({ method: "confirm", title: "Run make?", message: "m", options: [] });
    expect(notices().at(-1)).toContain("waits for an answer on the screen: Run make?");
  } finally {
    Object.assign(silence, kept);
  }
});
