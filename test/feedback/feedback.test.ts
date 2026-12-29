import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BranchMessage } from "../../src/contract.ts";
import { blankSecrets, logText, mask, transcriptText } from "../../src/feedback/collect.ts";
import { createCrashMarker } from "../../src/feedback/crash.ts";
import { createFeedback } from "../../src/feedback/index.ts";
import { birthOf, ownMark } from "../../src/core/process.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(async () => {
  await fake?.fire("session_shutdown", { reason: "quit" });
  fake?.dispose();
  fake = undefined;
});

const at = new Date("2026-12-29T12:00:00Z");
const key = `sk-ant-api03-${"a1B2c3D4".repeat(6)}`;
const folder = (world: Fake) => join(dirname(world.api.settings.path()), "feedback");
const reports = (world: Fake) => (existsSync(folder(world)) ? readdirSync(folder(world)).filter((name) => name.startsWith("report-")) : []);

test("the conversation keeps its last 50 messages, cuts long ones in the middle and leaves out what layers keep", () => {
  const messages: BranchMessage[] = [
    ...Array.from({ length: 60 }, (_, i): BranchMessage => ({ role: i % 2 ? "assistant" : "user", text: `message ${i}`, model: undefined })),
    { role: "custom", text: "a memory note", model: undefined },
    { role: "toolResult", text: `${"h".repeat(1200)}${"m".repeat(500)}${"t".repeat(1200)}`, model: undefined },
  ];
  const lines = transcriptText(messages).split("\n");
  expect(lines).toHaveLength(50);
  expect(lines[0]).toBe("assistant: message 11");
  expect(lines.join("\n")).not.toContain("memory note");
  expect(lines.at(-1)).toBe(`toolResult: ${"h".repeat(1200)} [500 characters cut] ${"t".repeat(1200)}`);
  expect(transcriptText([{ role: "user", text: "x".repeat(2400), model: undefined }])).toBe(`user: ${"x".repeat(2400)}`);
  expect(transcriptText([{ role: "assistant", text: " \n", model: undefined }])).toBe("assistant: (no text)");
});

test("logs give the last quarter of an hour, 200 lines per file at most, and only fields that hold no content", () => {
  fake = createFake();
  const dir = join(fake.home, "agent", "logs");
  mkdirSync(dir, { recursive: true });
  const line = (minutes: number, more: object = {}) => JSON.stringify({ ts: new Date(at.getTime() - minutes * 60_000).toISOString(), level: "info", event: "turn", ...more });
  writeFileSync(join(dir, "engine.log"), [line(20, { event: "old" }), line(5, { prompt: "secret words", reason: "r".repeat(161), code: "x\ny", attempt: 2 }), "not json", ...Array.from({ length: 250 }, (_, i) => line(1, { turn: i }))].join("\n"));
  writeFileSync(join(dir, "engine.log.1"), line(1, { event: "rotated" }));
  const text = logText(join(fake.home, "agent"), at);
  const kept = text.split("\n").slice(1);
  expect(text.split("\n")[0]).toBe("### engine.log");
  expect(kept).toHaveLength(200);
  expect(JSON.parse(kept.at(-1)!)).toEqual({ ts: expect.any(String), level: "info", event: "turn", turn: 249 });
  expect(text).not.toContain("rotated");
  expect(text).not.toContain("old");
  writeFileSync(join(dir, "engine.log"), [line(5, { prompt: "secret words", reason: "r".repeat(161), code: "x\ny", attempt: 2, pid: 7 }), "x".repeat(600 * 1024), line(2, { event: "last" })].join("\n"));
  expect(logText(join(fake.home, "agent"), at).split("\n").slice(1).map((one) => JSON.parse(one).event)).toEqual(["last"]);
  writeFileSync(join(dir, "engine.log"), [line(20, { event: "old" }), line(5, { prompt: "secret words", reason: "r".repeat(161), code: "x\ny", attempt: 2, pid: 7 })].join("\n"));
  expect(logText(join(fake.home, "agent"), at).split("\n").slice(1).map((one) => JSON.parse(one))).toEqual([{ ts: expect.any(String), level: "info", event: "turn", attempt: 2, pid: 7 }]);
  expect(logText(join(fake.home, "nowhere"), at)).toBe("");
});

test("settings lose the values under secret names and in headers and env; text loses what looks like a secret", () => {
  expect(
    blankSecrets({ apiKey: "k1", maxTokens: 5, nested: { refresh_token: "t", list: [{ password: "p" }] }, headers: { "X-Custom": "v" }, env: { HOME: "/h" }, url: "https://user:pw@example.com/x", plain: "stays" }),
  ).toEqual({ apiKey: "<blanked>", maxTokens: 5, nested: { refresh_token: "<blanked>", list: [{ password: "<blanked>" }] }, headers: { "X-Custom": "<blanked>" }, env: { HOME: "<blanked>" }, url: "https://<blanked>@example.com/x", plain: "stays" });
  const found = mask(`key ${key} and password = "hunter2hunter2" and GITHUB_TOKEN=abcdef123456 and ticket-42`, ["ticket-[0-9]+"]);
  expect(found.text).not.toContain(key);
  expect(found.text).not.toContain("hunter2hunter2");
  expect(found.text).not.toContain("abcdef123456");
  expect(found.text).not.toContain("ticket-42");
  expect(found.masked).toBe(4);
});

test("the report is shown before it is written, written only to a private file, and never without a yes", async () => {
  fake = createFake(createFeedback(() => at));
  fake.hasUI = true;
  fake.mode = "tui";
  fake.api.settings.set({ trustedWorkspaces: [fake.home] });
  const asked: string[][] = [];
  const choose = (...answers: string[]) => {
    fake!.answers.select = (_title, options) => (asked.push([...options]), answers.shift());
  };
  choose("Cancel");
  await fake.run("bug", `it broke, my key is ${key}`);
  expect(reports(fake)).toEqual([]);
  expect(fake.notes.at(-1)!.message).toBe("No report was written.");
  expect(asked[0]).toEqual(["Write the report file", "See exactly what is written", "Cancel"]);

  choose("See exactly what is written", "Write the report file");
  await fake.run("bug", `it broke, my key is ${key}`);
  const [name] = reports(fake);
  const shown = fake.notes.at(-2)!.message;
  const written = readFileSync(join(folder(fake), name!), "utf8");
  expect(written).toBe(`${shown}\n`);
  expect(written).not.toContain(key);
  for (const heading of ["## Description", "## App and system", "## This conversation (last 50 messages)", "## Settings"]) expect(written).toContain(heading);
  expect(written).toContain('"trustedWorkspaces"');
  // The engine of the fake carries the brand of the layer, as the real one does.
  expect(written).toContain(`numaru 0.1.0 · engine 0.1.0 (layer API 1.4.0) · node ${process.versions.node} · bun ${process.versions.bun}`);
  expect(statSync(join(folder(fake), name!)).mode & 0o777).toBe(0o600);
  expect(statSync(folder(fake)).mode & 0o777).toBe(0o700);
  expect(fake.notes.at(-1)!.message).toContain(join(folder(fake), name!));

  fake.answers.input = "  ";
  choose("Write the report file");
  await fake.run("bug", "");
  expect(reports(fake)).toHaveLength(1);
  fake.hasUI = false;
  await fake.run("bug", "no screen");
  expect(reports(fake)).toHaveLength(1);
  expect(fake.notes.at(-1)).toMatchObject({ type: "warning" });
});

test("a run that ended without a clean stop is told at the next start in a terminal and named in the next report once", async () => {
  const world = createFake(createFeedback(() => at));
  fake = world;
  world.mode = "tui";
  world.hasUI = true;
  const running = join(folder(world), "running");
  await world.fire("session_start", { reason: "startup" });
  expect(readdirSync(running)).toEqual([`${process.pid}.json`]);
  await world.fire("session_shutdown", { reason: "new" });
  expect(readdirSync(running)).toEqual([`${process.pid}.json`]);
  await world.fire("session_shutdown", { reason: "quit" });
  expect(readdirSync(running)).toEqual([]);

  world.dispose();
  const next = createFake(createFeedback(() => at));
  fake = next;
  mkdirSync(join(folder(next), "running"), { recursive: true });
  writeFileSync(join(folder(next), "running", "999999999.json"), JSON.stringify({ pid: 999999999, startedAt: "2026-12-29T10:00:00.000Z" }));
  next.mode = "tui";
  next.hasUI = true;
  next.answers.select = () => "Write the report file";
  await next.fire("session_start", { reason: "startup" });
  expect(next.notes.at(-1)!.message).toContain("stopped unexpectedly last time");
  await next.run("bug-report", "after the crash");
  await next.run("bug-report", "later");
  const texts = reports(next).sort().map((name) => readFileSync(join(folder(next), name), "utf8"));
  expect(texts.filter((text) => text.includes("A run started 2026-12-29T10:00:00.000Z ended without a clean stop."))).toHaveLength(1);
});

test("two starts that find the same stopped run report it once, and only a terminal keeps a marker", async () => {
  fake = createFake(createFeedback(() => at));
  const dir = join(fake.home, "marks");
  const io = (pid: number) => ({ pid, alive: (other: number) => other === pid, mark: () => `${pid} -`, now: () => at });
  const first = createCrashMarker(dir, io(1));
  first.markRunning();
  const [one, two] = [createCrashMarker(dir, io(2)), createCrashMarker(dir, io(3))];
  expect([...one.takeStopped(), ...two.takeStopped()]).toEqual([at.toISOString()]);
  expect(readdirSync(join(dir, "running"))).toEqual([]);
  // A run another start has claimed is left to it; a claim older than a day lost its owner, and the marker goes unreported.
  first.markRunning();
  const text = readFileSync(join(dir, "running", "1.json"), "utf8");
  const claim = join(dir, "claims", createHash("sha256").update("1.json").update("\0").update(text).digest("hex"));
  writeFileSync(claim, "");
  expect(one.takeStopped()).toEqual([]);
  expect(readdirSync(join(dir, "running"))).toEqual(["1.json"]);
  const old = new Date(at.getTime() - 25 * 60 * 60 * 1000);
  utimesSync(claim, old, old);
  expect(one.takeStopped()).toEqual([]);
  expect(readdirSync(join(dir, "running"))).toEqual([]);
  fake.mode = "rpc";
  fake.hasUI = true;
  await fake.fire("session_start", { reason: "startup" });
  expect(existsSync(join(folder(fake), "running"))).toBe(false);
});

test("a stopped run is told although its pid now belongs to another live process", async () => {
  fake = createFake(createFeedback(() => at));
  const running = join(folder(fake), "running");
  mkdirSync(running, { recursive: true });
  // The parent of the test runner lives, but it began at another moment than the run that wrote this marker.
  const reused = process.ppid;
  writeFileSync(join(running, `${reused}.json`), JSON.stringify({ pid: reused, mark: `${reused} ${birthOf(reused)?.replace(/\d+$/, "1") ?? "ps:1"}`, startedAt: "2026-12-29T09:00:00.000Z" }));
  writeFileSync(join(running, "1.json"), JSON.stringify({ pid: 1, mark: `1 ${birthOf(1) ?? "-"}`, startedAt: "2026-12-29T08:00:00.000Z" }));
  fake.mode = "tui";
  fake.hasUI = true;
  await fake.fire("session_start", { reason: "startup" });
  expect(fake.notes.at(-1)!.message).toContain("stopped unexpectedly last time");
  expect(readdirSync(running).sort()).toEqual(["1.json", `${process.pid}.json`].sort());
  expect(JSON.parse(readFileSync(join(running, `${process.pid}.json`), "utf8")).mark).toBe(ownMark());
});

test("only the end of a long log is read", () => {
  fake = createFake();
  const dir = join(fake.home, "agent", "logs");
  mkdirSync(dir, { recursive: true });
  const line = JSON.stringify({ ts: at.toISOString(), event: "last" });
  writeFileSync(join(dir, "engine.log"), `${"x".repeat(4 * 1024 * 1024)}\n${line}\n`);
  const reads = spyOn(fs, "readFileSync");
  const allocated = spyOn(Buffer, "alloc");
  try {
    expect(logText(join(fake.home, "agent"), at)).toBe(`### engine.log\n${line}`);
    expect(reads).not.toHaveBeenCalled();
    expect(Math.max(0, ...allocated.mock.calls.map(([size]) => size))).toBeLessThanOrEqual(512 * 1024);
  } finally {
    reads.mockRestore();
    allocated.mockRestore();
  }
});
