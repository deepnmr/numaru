import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const skill = join(repo, "skills", "give-me-tips");
const script = join(skill, "scripts", "notices.mjs");
const node = Bun.which("node")!;
const source = (path: string) => readFileSync(join(repo, path), "utf8");

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-tips-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Item {
  kind: string;
  file: string;
  line: number;
  feature: string[];
  text: string;
  name?: string;
  level?: string;
  pieces?: string[];
  fit?: number;
}
interface Feature {
  name: string;
  on: boolean;
  inHelpers: boolean;
  changed: string[];
  settings: Record<string, unknown>;
  thisProject?: Record<string, unknown>;
}
interface Listing {
  version: string;
  settingsProblem: string | null;
  features: Feature[];
  items: Item[];
}
function run(...args: string[]) {
  const done = spawnSync(node, [script, "--settings", join(dir, "settings.json"), ...args], { encoding: "utf8", cwd: dir, maxBuffer: 16 * 1024 * 1024 });
  return { code: done.status, error: done.stderr, value: done.stdout ? (JSON.parse(done.stdout) as Listing) : undefined };
}
const listing = (...args: string[]) => {
  const done = run(...args);
  expect([done.code, done.error]).toEqual([0, ""]);
  return done.value!;
};
const best = (line: string) => listing("--find", line).items[0]!;

test("a line as the user saw it leads to the place in the source that makes it", () => {
  expect(best("Model fallback: anthropic/claude-x -> openai/gpt-5 (rate_limit)")).toMatchObject({ kind: "notice", file: "src/models/index.ts", feature: ["models"], level: "warning" });
  expect(best("recalled memory: The note records that the tests need a longer timeout.")).toMatchObject({ kind: "message", file: "src/kibitzer/index.ts", name: "kibitzer" });
  expect(best("Kibitzer failed three times in a row and will keep trying: 503")).toMatchObject({ file: "src/kibitzer/index.ts", level: "warning" });
  expect(best("numaru 2027.1.1 is available. Update: npx numaru@latest.")).toMatchObject({ file: "src/admin/update-notice.ts", feature: ["admin"] });
  expect(best("Goal cleared directly (no screen).")).toMatchObject({ file: "src/goal/index.ts" });
  expect(best("This folder is not in a git repository with a commit, so nothing can be measured.")).toMatchObject({ file: "src/initdeep/index.ts", level: "warning" });
  expect(best("YOLO: convenience approvals on")).toMatchObject({ kind: "status", name: "yolo", feature: ["guard"] });
  expect(listing("--find", "zzzz qqqq nothing like this").items).toEqual([]);
});

test("every item points at the line that shows it, and declarations of the contract are no items", () => {
  const all = listing();
  expect(all.version).toBe(JSON.parse(source("layer.json")).version);
  expect(all.items.length).toBeGreaterThan(50);
  for (const item of all.items) {
    const line = source(item.file).split("\n")[item.line - 1]!;
    expect([item.file, item.line, /notify|setStatus|setWidget|display: true|register(Command|Flag)|\w+\(/.test(line)]).toEqual([item.file, item.line, true]);
  }
  expect(all.items.filter((item) => item.file === "src/contract.ts" || item.file === "src/services.ts")).toEqual([]);
  const kinds = new Set(all.items.map((item) => item.kind));
  for (const kind of ["notice", "status", "widget", "message", "command", "flag"]) expect(kinds).toContain(kind);
  expect(all.items.find((item) => item.kind === "command" && item.name === "usage")?.text).toContain("token usage");
});

test("what this user can see follows the disabled list, the own settings and the overrides of this project", () => {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ disabled: ["kibitzer"], admin: { updateCheck: false }, memory: { projects: { [dir]: { recall: false } } } }));
  const { features, settingsProblem } = listing();
  const by = Object.fromEntries(features.map((feature) => [feature.name, feature]));
  expect(settingsProblem).toBeNull();
  expect(by.kibitzer).toMatchObject({ on: false, settings: { enabled: true, maxItems: 2, toolBudget: 8 } });
  expect(by.admin).toMatchObject({ on: true, changed: ["updateCheck"], settings: { updateCheck: false, registry: "https://registry.npmjs.org" } });
  expect(by.memory!.thisProject).toEqual({ recall: false });
  expect(by.memory!.settings.recall).toBe(true);
  expect([by.memory!.inHelpers, by.panel!.inHelpers]).toEqual([true, false]);
  writeFileSync(join(dir, "settings.json"), "{ broken");
  expect(listing().settingsProblem).toContain("JSON");
});

test("a feature can be asked for alone; wrong calls say how to call", () => {
  const kibitzer = listing("--feature", "kibitzer");
  expect(kibitzer.features.map((feature) => feature.name)).toEqual(["kibitzer"]);
  expect(new Set(kibitzer.items.map((item) => item.file.split("/")[1]))).toEqual(new Set(["kibitzer"]));
  const wrong = run("--nothing", "x");
  expect(wrong.code).toBe(2);
  expect(wrong.error).toContain("usage: notices.mjs");
});

test("the pages of the skill tell the numbers the source holds", () => {
  const page = readFileSync(join(skill, "references", "kibitzer.md"), "utf8");
  const code = ["src/kibitzer/index.ts", "src/kibitzer/events.ts", "src/kibitzer/slots.ts", "src/kibitzer/worker.ts", "src/kibitzer/settings.ts", "src/kibitzer/text.ts"].map(source).join("\n");
  for (const [inCode, onPage] of [
    [/const quietMs = 90_000;/, "90 seconds"],
    [/const longestMs = 300_000;/, "5 minutes in all"],
    [/const cooldownMs = 600_000;\nconst cooldownWakes = 2;/, "After two wakes that passed something on, it rests until ten minutes"],
    [/const candidates = 5;/, "keeps the best 5"],
    [/const recentPrompts = 6;\nconst recentTools = 8;/, "last 6 prompts"],
    [/const kept = 20;\nconst digestChars = 1024;/, "The newest 20 events stay whole"],
    [/tryLock\(join\(folder, `wake-\$\{place\}`\)\)/, "A place whose process is gone"],
    [/waitMs = 15_000/, "up to 15 seconds"],
    [/const requestChars = 1900;/, "at most 1900"],
    [/text.length > 200/, "at most 200 characters"],
    [/maxItems: 2,[\s\S]*sidecarMaxTokens: 48000,\s*maxConcurrentWakes: 2,\s*toolBudget: 8,/, "(48000)"],
    [/caps: EventCaps = \{ toolArgs: 400, resultHead: 600, assistant: 1500, prompt: 4000 \}/, "prompt 4000 characters, answer 1500, tool arguments 400"],
    [/0\.6\b/, "60% of"],
    [/Math\.min\(300_000, 1000 \* 2 \*\* failures\) \* \(0\.5 \+ Math\.random\(\) \/ 2\)/, "doubling up to 5 minutes, times a random 0.5 to 1"],
  ] as const) {
    expect([String(inCode), inCode.test(code)]).toEqual([String(inCode), true]);
    expect([onPage, page.includes(onPage)]).toEqual([onPage, true]);
  }
  const fallback = readFileSync(join(skill, "references", "fallback.md"), "utf8");
  expect(source("src/models/index.ts")).toContain("`Model fallback: ${event.from.provider}/${event.from.id} -> ${event.to.provider}/${event.to.id} (${event.reason})`");
  for (const reason of ["auth", "rate_limit", "server_error", "connection"]) {
    expect(source("src/models/fallback.ts")).toContain(`return "${reason}"`);
    expect(fallback).toContain(`\`${reason}\``);
  }
  expect(source("src/models/fallback.ts")).toContain(".slice(0, 1024)");
});
