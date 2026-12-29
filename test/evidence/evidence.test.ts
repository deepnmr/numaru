import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createEvidenceFeature } from "../../src/evidence/index.ts";
import { sweepEvidence } from "../../src/evidence/sweep.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

const day = 86_400_000;
const now = Date.parse("2026-12-01T00:00:00.000Z");
let project: string;
let config: string;
let fake: Fake | undefined;
beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "numaru-evidence-")));
  config = join(project, "config");
  mkdirSync(config);
});
afterEach(() => {
  fake?.dispose();
  fake = undefined;
  rmSync(project, { recursive: true, force: true });
});

/** Files with their age in days; folders on the way get the age of the newest file below them. */
function put(root: string, files: Record<string, number>) {
  for (const path of Object.keys(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "x");
  }
  for (const [path, days] of Object.entries(files)) {
    const at = new Date(now - days * day);
    for (let file = join(root, path); file.startsWith(join(root, ".numaru", "")); file = dirname(file)) {
      const before = statSync(file).mtimeMs;
      if (file === join(root, path) || before < at.getTime() || before > now) utimesSync(file, at, at);
    }
  }
}
const sweep = (retentionDays = 30, home = join(project, "elsewhere")) => sweepEvidence(project, { retentionDays, now, configRoot: config, home });
const left = (folder: string) => readdirSync(join(project, ".numaru", folder)).sort();

test("proof in which nothing changed for 30 days goes, the rest stays", () => {
  put(project, {
    ".numaru/screenshots/old.png": 45,
    ".numaru/screenshots/new.png": 3,
    ".numaru/images/old.png": 31,
    ".numaru/handoff/2026-10-01.md": 60,
    ".numaru/ulw/old-task/progress.md": 40,
    ".numaru/ulw/mixed/brief.md": 40,
    ".numaru/ulw/mixed/progress.md": 2,
    ".numaru/ulw/review/old/tries.md": 40,
    ".numaru/ulw/review/new/tries.md": 1,
    ".numaru/evidence/ulw/session-a/G1/a1/log.txt": 50,
    ".numaru/plans/kept.md": 400,
  });
  // A change deep inside counts, though the folder itself looks old.
  utimesSync(join(project, ".numaru/ulw/mixed"), new Date(now - 40 * day), new Date(now - 40 * day));
  const result = sweep();
  expect(result.removed.sort()).toEqual([
    ".numaru/evidence/ulw/session-a",
    ".numaru/handoff/2026-10-01.md",
    ".numaru/images/old.png",
    ".numaru/screenshots/old.png",
    ".numaru/ulw/old-task",
    ".numaru/ulw/review/old",
  ]);
  expect(result.failed).toEqual([]);
  expect(left("screenshots")).toEqual(["new.png"]);
  expect(left("ulw")).toEqual(["mixed", "review"]);
  expect(left("ulw/review")).toEqual(["new"]);
  expect(existsSync(join(project, ".numaru/plans/kept.md"))).toBe(true);
});

test("0 keeps everything, and so does a session in the home folder", () => {
  put(project, { ".numaru/screenshots/old.png": 2000 });
  expect(sweep(0)).toMatchObject({ removed: [], skipped: "turned off" });
  expect(sweep(30, project)).toMatchObject({ removed: [], skipped: "the session works in the home folder" });
  expect(left("screenshots")).toEqual(["old.png"]);
});

test("numaru's own folder is no project's proof, also when it was moved beside the project", () => {
  put(project, { ".numaru/images/old.png": 90 });
  expect(sweepEvidence(project, { retentionDays: 30, now, configRoot: join(project, ".numaru"), home: join(project, "elsewhere") })).toMatchObject({
    removed: [],
    skipped: "the .numaru folder of the session is numaru's own",
  });
  expect(left("images")).toEqual(["old.png"]);
});

test("two sessions that sweep at once remove each unit once and report no failure", async () => {
  const files: Record<string, number> = {};
  for (let i = 0; i < 300; i++) for (let j = 0; j < 6; j++) files[`.numaru/ulw/task-${i}/deep/f${j}.md`] = 60;
  put(project, files);
  const go = join(project, "go");
  const script = `
    const { existsSync } = require("node:fs");
    const { sweepEvidence } = require(${JSON.stringify(join(import.meta.dir, "../../src/evidence/sweep.ts"))});
    while (!existsSync(${JSON.stringify(go)}));
    const result = sweepEvidence(${JSON.stringify(project)}, { retentionDays: 30, now: ${now}, configRoot: ${JSON.stringify(config)}, home: "/nonexistent" });
    console.log(JSON.stringify(result));`;
  const run = () =>
    new Promise<{ removed: string[]; failed: unknown[]; skipped?: string }>((done, fail) => {
      const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.on("error", fail);
      child.on("close", () => done(JSON.parse(out)));
    });
  const both = [run(), run()];
  await Bun.sleep(300);
  writeFileSync(go, "");
  const results = await Promise.all(both);
  expect(results.flatMap((result) => result.failed)).toEqual([]);
  expect(results.flatMap((result) => result.removed).length).toBe(300);
  expect(existsSync(join(project, ".numaru", "ulw", "task-0", "deep"))).toBe(false);
});

test("nothing is removed through a link", () => {
  const outside = join(project, "outside");
  mkdirSync(join(outside, "shots"), { recursive: true });
  writeFileSync(join(outside, "shots", "old.png"), "x");
  writeFileSync(join(outside, "target.md"), "x");
  const old = new Date(now - 90 * day);
  for (const path of [join(outside, "shots", "old.png"), join(outside, "shots"), join(outside, "target.md")]) utimesSync(path, old, old);
  put(project, { ".numaru/ulw/with-link/brief.md": 90 });
  mkdirSync(join(project, ".numaru", "images"), { recursive: true });
  symlinkSync(join(outside, "shots"), join(project, ".numaru", "screenshots"));
  symlinkSync(join(outside, "target.md"), join(project, ".numaru", "images", "link.png"));
  lutimesSync(join(project, ".numaru", "images", "link.png"), old, old);
  symlinkSync(join(outside, "target.md"), join(project, ".numaru", "ulw", "with-link", "link.md"));
  lutimesSync(join(project, ".numaru", "ulw", "with-link", "link.md"), old, old);
  utimesSync(join(project, ".numaru", "ulw", "with-link"), old, old);
  const result = sweep();
  expect(result.removed).toEqual([".numaru/ulw/with-link"]);
  expect(existsSync(join(outside, "shots", "old.png"))).toBe(true);
  expect(existsSync(join(outside, "target.md"))).toBe(true);
  expect(left("images")).toEqual(["link.png"]);
  rmSync(join(project, ".numaru", "screenshots"));
  rmSync(join(project, ".numaru"), { recursive: true });
  symlinkSync(outside, join(project, ".numaru"));
  expect(sweep()).toMatchObject({ removed: [], skipped: ".numaru is not a plain folder" });
});

test("what running or resumable work names stays", () => {
  put(project, {
    ".numaru/evidence/ulw/open-run/G1/a1/log.txt": 90,
    ".numaru/evidence/ulw/done-run/G1/a1/log.txt": 90,
    ".numaru/ulw/plan-task/brief.md": 90,
    ".numaru/ulw/graph-task/claims.md": 90,
    ".numaru/ulw/team-task/notes.md": 90,
    ".numaru/ulw/finished-graph/claims.md": 90,
    ".numaru/screenshots/in-plan.png": 90,
  });
  mkdirSync(join(project, ".numaru/ulw-loop/open-run"), { recursive: true });
  writeFileSync(join(project, ".numaru/ulw-loop/open-run/goals.json"), JSON.stringify({ version: 1, goals: [] }));
  mkdirSync(join(project, ".numaru/ulw-loop/done-run"), { recursive: true });
  writeFileSync(join(project, ".numaru/ulw-loop/done-run/goals.json"), JSON.stringify({ version: 1, goals: [], completedAt: "2026-10-01T00:00:00Z" }));
  mkdirSync(join(project, ".numaru/ulw-execute"), { recursive: true });
  writeFileSync(join(project, ".numaru/plans.md"), "- [ ] look at .numaru/screenshots/in-plan.png\n");
  writeFileSync(
    join(project, ".numaru/ulw-execute/works.json"),
    JSON.stringify({ revision: 1, works: [{ plan: ".numaru/plans.md", status: "paused", note: "state in .numaru/ulw/plan-task" }, { plan: "x.md", status: "completed", note: ".numaru/ulw/finished-graph" }] }),
  );
  const run = (status: string, prompt: string) => {
    const dir = join(config, "graph", "session", `run-${status}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.json"), JSON.stringify({ status, definition: { nodes: [{ prompt }] } }));
  };
  run("failed", "DELIVERABLE: .numaru/ulw/graph-task/claims.md");
  run("completed", "DELIVERABLE: .numaru/ulw/finished-graph/claims.md");
  mkdirSync(join(config, "teams", "t1"), { recursive: true });
  writeFileSync(join(config, "teams", "t1", "state.json"), JSON.stringify({ status: "active" }));
  writeFileSync(join(config, "teams", "t1", "tasks.json"), JSON.stringify([{ description: `see ${join(project, ".numaru/ulw/team-task")}` }]));
  expect(sweep().removed.sort()).toEqual([".numaru/evidence/ulw/done-run", ".numaru/ulw/finished-graph"]);
});

test("a session sweeps a while after it started, and settings it cannot read keep everything", async () => {
  fake = createFake(createEvidenceFeature({ delayMs: 0, now: () => now }));
  const home = fake.home;
  put(home, { ".numaru/screenshots/old.png": 45 });
  const log = join(home, ".numaru", "evidence-retention.jsonl");
  fake.setSettings("evidence", { retentionDays: -1 });
  await fake.fire("session_start", { reason: "startup" });
  await Bun.sleep(20);
  expect(existsSync(join(home, ".numaru/screenshots/old.png"))).toBe(true);
  expect(JSON.parse(readFileSync(log, "utf8").trim())).toMatchObject({ skipped: "the settings cannot be read", removed: [] });
  // The session of the fake works beside numaru's own folder.
  fake.setSettings("evidence", { retentionDays: 30 });
  await fake.fire("session_start", { reason: "startup" });
  await Bun.sleep(20);
  expect(existsSync(join(home, ".numaru/screenshots/old.png"))).toBe(true);
  const elsewhere = join(home, "config");
  mkdirSync(elsewhere);
  const configRoot = fake.shared.configRoot;
  fake.shared.configRoot = () => elsewhere;
  try {
    await fake.fire("session_start", { reason: "startup" });
    await Bun.sleep(20);
  } finally {
    fake.shared.configRoot = configRoot;
  }
  expect(existsSync(join(home, ".numaru/screenshots/old.png"))).toBe(false);
  expect(JSON.parse(readFileSync(join(elsewhere, "evidence-retention.jsonl"), "utf8").trim())).toMatchObject({ retentionDays: 30, removed: [".numaru/screenshots/old.png"], cwd: home });
});
