import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const skill = join(repo, "skills", "frontend");
const library = join(repo, "third-party", "frontend");
const texts = new Map([["SKILL.md", readFileSync(join(skill, "SKILL.md"), "utf8")], ...readdirSync(join(skill, "references")).map((name) => [name, readFileSync(join(skill, "references", name), "utf8")] as const)]);
const names = (folder: string) => readdirSync(join(library, folder)).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3));

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-frontend-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("the material of others is as published, with the license of each project", () => {
  const checked = spawnSync("node", [join(repo, "scripts", "third-party.mjs")], { encoding: "utf8" });
  expect(checked.stderr).toBe("");
  expect(checked.status).toBe(0);
  const sources = JSON.parse(readFileSync(join(library, "SOURCES.json"), "utf8")) as Record<string, { commit: string; license: string }>;
  const notice = readFileSync(join(repo, "NOTICE"), "utf8");
  for (const [name, { commit, license }] of Object.entries(sources)) {
    expect(readFileSync(join(library, name, "LICENSE"), "utf8")).toContain(license === "MIT" ? "MIT License" : "Apache License");
    expect(notice).toContain(commit);
  }
});

test("every file the skill names is there, and every text is reachable from it", () => {
  for (const [name, text] of texts) {
    for (const [, path] of text.matchAll(/LIB\/([a-z-]+\/[\w./-]+\.(?:md|py))/g)) expect([name, path, existsSync(join(library, path!))]).toEqual([name, path, true]);
    for (const [, path] of text.matchAll(/`(?:DIR\/)?(?:references\/)?([a-z-]+\.md)`/g)) {
      const known = texts.has(path!) || existsSync(join(library, "taste-skill", path!)) || existsSync(join(library, "open-design", path!)) || path === "design-tokens.md";
      expect([name, path, known]).toEqual([name, path, true]);
    }
    for (const [, path] of text.matchAll(/<this skill>\/(scripts\/[a-z]+\.mjs)/g)) expect(existsSync(join(skill, path!))).toBe(true);
  }
  const all = [...texts.values()].join("\n");
  for (const name of texts.keys()) if (name !== "SKILL.md") expect(all).toContain(name);
});

test("the list of brands and guides names each file once and no other", () => {
  const text = texts.get("library.md")!;
  const table = text.slice(text.indexOf("| Field |"), text.indexOf("## By mood"));
  const listed = [...table.matchAll(/`([a-z][a-z.]*)`/g)].map((match) => match[1]!);
  expect(listed.toSorted()).toEqual(names("open-design").toSorted());
  const moods = [...text.slice(text.indexOf("## By mood"), text.indexOf("## Not in the list")).matchAll(/`([a-z][a-z.]*)`/g)].map((match) => match[1]!).filter((name) => name !== "aside.md");
  for (const name of moods) expect(listed).toContain(name);
  for (const name of names("taste-skill").filter((item) => item !== "stitch-design-example")) expect(text).toContain(`\`${name}\``);
  const lanes = texts.get("design-lanes.md")!;
  const known = [...names("designpowers/skills"), ...names("designpowers/agents")];
  for (const [, name] of lanes.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)) expect(known).toContain(name!);
});

test("each search the skill promises finds something", () => {
  const text = texts.get("search.md")!;
  const domains = [...text.slice(text.indexOf("| `--domain`"), text.indexOf("`--stack`:")).matchAll(/^\| (`[^|]+) \|/gm)].flatMap((row) => [...row[1]!.matchAll(/`([a-z]+)`/g)].map((match) => match[1]!));
  const stacks = [...text.slice(text.indexOf("`--stack`:"), text.indexOf(". The program's help")).matchAll(/`([a-z-]+)`/g)].map((match) => match[1]!).filter((name) => name !== "--stack");
  expect(domains).toHaveLength(10);
  expect(stacks).toHaveLength(13);
  const search = (...args: string[]) => spawnSync("python3", ["-B", join(library, "ui-ux-pro-max", "scripts", "search.py"), ...args], { encoding: "utf8", cwd: dir });
  const queries: Record<string, string> = { react: "list rerender memo", web: "focus outline form" };
  for (const [flag, name] of [...domains.map((name) => ["--domain", name]), ...stacks.map((name) => ["--stack", name])]) {
    const found = search((flag === "--domain" ? queries[name!] : undefined) ?? "dashboard list color button image performance", flag!, name!, "-n", "1");
    expect([name, found.status, found.stderr]).toEqual([name, 0, ""]);
    expect([name, found.stdout.includes("### Result 1")]).toEqual([name, true]);
  }
  expect(search("calm wellness booking", "--design-system", "-p", "Calm").stdout).toMatch(/calm/i);
  expect(readdirSync(dir)).toEqual([]);
});

/** A Chrome that only opens its port, and a Lighthouse that tells prepared points. */
function prepared(points: Record<"mobile" | "desktop", number[]>) {
  const chrome = join(dir, "chrome");
  writeFileSync(chrome, `#!/bin/sh\necho "$@" >> "${join(dir, "started")}"\nfor a in "$@"; do case "$a" in --user-data-dir=*) printf '4711\\n/x' > "\${a#*=}/DevToolsActivePort";; esac; done\nexec sleep 60\n`);
  chmodSync(chrome, 0o755);
  const module = join(dir, "node_modules", "lighthouse");
  mkdirSync(module, { recursive: true });
  writeFileSync(join(dir, "package.json"), "{}");
  writeFileSync(join(module, "package.json"), '{"name":"lighthouse","type":"module","main":"index.js"}');
  writeFileSync(
    join(module, "index.js"),
    `const points = ${JSON.stringify(points)};
export const desktopConfig = { desktop: true };
export default async (url, flags, config) => {
  const score = points[config?.desktop ? "desktop" : "mobile"].shift() / 100;
  if (flags.port !== 4711) throw new Error("wrong port");
  return { lhr: { marked: score, categories: { performance: { score, auditRefs: [{ id: "small", weight: 1 }, { id: "large", weight: 10 }, { id: "fine", weight: 5 }, { id: "told", weight: 0 }] }, seo: { score: 1, auditRefs: [] } },
    audits: { small: { score: 0.5, title: "S" }, large: { score, title: "L", displayValue: "3 s" }, fine: { score: 1, title: "F" }, told: { score: 0, title: "T" } } } };
};`,
  );
  return (...args: string[]) => {
    const done = spawnSync("node", [join(skill, "scripts", "lighthouse.mjs"), ...args], { encoding: "utf8", cwd: dir, env: { ...process.env, NUMARU_BROWSER: chrome, NUMARU_HOME: join(dir, "home"), TMPDIR: dir } });
    return { code: done.status, error: done.stderr, value: done.stdout ? JSON.parse(done.stdout) : undefined };
  };
}

test("the middle run counts, and losses come dearest first", () => {
  const run = prepared({ mobile: [100, 60, 90], desktop: [100, 100, 100] });
  const { code, value } = run("http://localhost:1/", "--out", "found");
  expect(code).toBe(1);
  expect(value).toMatchObject({ pass: false, runs: 3, results: [{ device: "mobile", scores: { performance: 90, seo: 100 }, spread: { performance: [100, 60, 90] }, pass: false }, { device: "desktop", pass: true }] });
  expect(value.results[0].losses.map((item: { id: string }) => item.id)).toEqual(["large", "small"]);
  expect(JSON.parse(readFileSync(join(dir, value.results[0].report), "utf8")).marked).toBe(0.9);
  expect(readdirSync(dir).filter((name) => name.startsWith("numaru-lighthouse-"))).toEqual([]);
  const starts = readFileSync(join(dir, "started"), "utf8").trim().split("\n");
  expect(starts).toHaveLength(6);
  for (const start of starts) expect(start).toContain("--use-mock-keychain --password-store=basic");
}, 30_000);

test("a lower threshold passes; wrong calls and a missing Lighthouse say what to do", () => {
  const run = prepared({ mobile: [91], desktop: [] });
  expect(run("http://localhost:1/", "--mobile-only", "--runs", "1", "--threshold", "90")).toMatchObject({ code: 0, value: { pass: true } });
  expect(run("--runs", "1").error).toContain("usage");
  expect(run("http://localhost:1/", "--runs", "0").error).toContain("from 1 to 9");
  expect(run("file:///etc/hosts").error).toContain("not understood");
  rmSync(join(dir, "node_modules"), { recursive: true });
  const missing = run("http://localhost:1/");
  expect(missing.code).toBe(2);
  expect(missing.error).toContain("--install");
}, 30_000);

test("the search for thick side borders finds the usual spellings and leaves ordinary borders alone", () => {
  const source = /rg -in '(border-[^']+)'/.exec(texts.get("quality.md")!)![1]!;
  const stripe = new RegExp(source, "i");
  const found = ['class="rounded-lg border-l-4 border-indigo-500"', "border-left: 4px solid #6366f1", 'borderLeft: "3px solid red"', "borderLeftWidth: 4", "border-l-[6px]", "border-inline-start: 3px solid"];
  const fine = ['class="border border-b border-primary"', "border-left: 1px solid", "border-top: 0", "border-radius: 8px", "border: 2px solid"];
  expect(found.filter((line) => !stripe.test(line))).toEqual([]);
  expect(fine.filter((line) => stripe.test(line))).toEqual([]);
});
