import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { propose, repository } from "../../src/initdeep/measure.ts";

const scripts = fileURLToPath(new URL("../../skills/init-deep/scripts/", import.meta.url));
let dir: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", stdio: "pipe" });
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-init-")));
  git("init", "-q");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function put(path: string, bytes: number | string) {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), typeof bytes === "string" ? bytes : "x".repeat(bytes - 1) + "\n");
}
function commit() {
  git("add", "-A");
  git("commit", "-qm", "c");
}
function run(script: string, ...args: string[]) {
  const done = spawnSync("node", [join(scripts, script), ...args], { encoding: "utf8", cwd: dir });
  return { code: done.status, error: done.stderr, value: done.stdout ? JSON.parse(done.stdout) : undefined };
}
const kb = 1024;

test("folders stay whole while they fit, large ones are taken apart, nothing is counted twice", () => {
  put("a/one.ts", 3 * kb);
  put("b/one.ts", 3 * kb);
  put("big/top.ts", 2 * kb);
  put("big/x/one.ts", 8 * kb);
  put("big/y/one.ts", 9 * kb);
  put("node_modules/m/index.js", 50 * kb);
  put("package-lock.json", 50 * kb);
  put("logo.png", "\x89PNG\0\0\0");
  put("big/AGENTS.md", 1 * kb);
  commit();
  const { value } = run("measure.mjs", "--chunk-kb", "10");
  expect(value).toMatchObject({ sourceBytes: 26 * kb, route: "inline", scanners: 3, writers: 1, nodes: 6, existing: ["big/AGENTS.md"] });
  expect(value.chunks.map((chunk: { dirs: string[] }) => chunk.dirs)).toEqual([["a/**", "b/**", "big/* (only the files directly in it)"], ["big/x/**"], ["big/y/**"]]);
  expect(value.chunks.reduce((sum: number, chunk: { bytes: number }) => sum + chunk.bytes, 0)).toBe(26 * kb);
});

test("the size decides between doing it here, a graph, and too much for one graph", () => {
  put("a.ts", 1 * kb);
  commit();
  expect(run("measure.mjs").value).toMatchObject({ route: "inline", scanners: 1 });
  for (let i = 0; i < 30; i++) put(`d${i}/f.ts`, 9 * kb);
  commit();
  const graph = run("measure.mjs", "--chunk-kb", "10").value;
  expect(graph).toMatchObject({ route: "graph", writers: 3 });
  expect(graph.writerPlan.flatMap((writer: { chunks: string[] }) => writer.chunks)).toEqual(graph.chunks.map((chunk: { id: string }) => chunk.id));
  expect(run("measure.mjs", "--chunk-kb", "10", "--max-nodes", "20").value.route).toBe("too-large");
  expect(run("measure.mjs", "--chunk-kb", "0").code).toBe(1);
});

test("the record is one the hint can read, and the mode decides what git sees", async () => {
  put("a.ts", "one\ntwo\n");
  commit();
  put("AGENTS.md", "# rules\n");
  const exclude = join(dir, ".git", "info", "exclude");
  writeFileSync(exclude, "mine.txt");
  expect(run("snapshot.mjs").value).toMatchObject({ mode: "local", loc: 2, fileCount: 1 });
  expect(git("status", "--porcelain")).toBe("");
  const once = readFileSync(exclude, "utf8");
  expect(once).toStartWith("mine.txt\n# >>> numaru");
  run("snapshot.mjs", "--mode", "local");
  expect(readFileSync(exclude, "utf8")).toBe(once);
  expect(await propose((await repository(dir))!)).toBeUndefined();
  expect(run("snapshot.mjs", "--mode", "committed").value.mode).toBe("committed");
  expect(readFileSync(exclude, "utf8")).toBe("mine.txt\n");
  expect(git("status", "--porcelain")).toContain("AGENTS.md");
  commit();
  expect(run("snapshot.mjs").value.mode).toBe("committed");
  expect(run("snapshot.mjs", "--mode", "local").value.note).toContain("tracked");
  expect(run("snapshot.mjs", "--mode", "x").code).toBe(1);
});
