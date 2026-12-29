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
      const known = texts.has(path!) || existsSync(join(library, "taste-skill", path!)) || existsSync(join(library, "open-design", path!)) || existsSync(join(library, "taste-copywriting", path!)) || path === "design-tokens.md";
      expect([name, path, known]).toEqual([name, path, true]);
    }
    for (const [, path] of text.matchAll(/<this skill>\/(scripts\/[a-z-]+\.mjs)/g)) expect(existsSync(join(skill, path!))).toBe(true);
  }
  const all = [...texts.values()].join("\n");
  for (const name of texts.keys()) if (name !== "SKILL.md") expect(all).toContain(name);
});

test("the list of brands and guides names each file once and no other", () => {
  const text = texts.get("library.md")!;
  const between = (from: string, to: string) => [...text.slice(text.indexOf(from), text.indexOf(to)).matchAll(/`([a-z][a-z.-]*)`/g)].map((match) => match[1]!);
  const whole = between("| Field |", "## Directions");
  const rows = text.slice(text.indexOf("| Direction |"), text.indexOf("## By mood")).split("\n").slice(2).filter(Boolean).map((row) => row.split("|").slice(2, 4).map((cell) => [...cell.matchAll(/`([a-z][a-z.-]*)`/g)].map((match) => match[1]!)));
  const listed = [...whole, ...rows.flatMap(([sheets]) => sheets!)];
  expect(listed.toSorted()).toEqual(names("open-design").toSorted());
  for (const [sheets, beside] of rows) {
    for (const name of sheets!) expect([name, readFileSync(join(library, "open-design", `${name}.md`), "utf8").includes("Token from style foundations")]).toEqual([name, true]);
    expect(beside!.length).toBeGreaterThan(0);
    for (const name of beside!) expect(whole).toContain(name);
  }
  for (const name of whole) expect([name, readFileSync(join(library, "open-design", `${name}.md`), "utf8").includes("Token from style foundations")]).toEqual([name, false]);
  const moods = between("## By mood", "## Not in the list").filter((name) => name !== "aside.md" && name !== "from-a-site.md");
  for (const name of moods) expect(whole).toContain(name);
  for (const name of names("taste-skill").filter((item) => item !== "stitch-design-example")) expect(text).toContain(`\`${name}\``);
  const lanes = texts.get("design-lanes.md")!;
  const known = [...names("designpowers/skills"), ...names("designpowers/agents")];
  for (const [, name] of lanes.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)) expect(known).toContain(name!);
});

test("the sheets the library warns about are the ones whose colors cannot be told apart", () => {
  const light = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const contrast = (one: string, other: string) => (Math.max(light(one), light(other)) + 0.05) / (Math.min(light(one), light(other)) + 0.05);
  const sheets = names("open-design").map((name) => ({ name, text: readFileSync(join(library, "open-design", `${name}.md`), "utf8") })).filter(({ text }) => text.includes("Token from style foundations"));
  const value = (text: string, role: string) => new RegExp(`\\*\\*${role}:\\*\\* \`(#[0-9A-Fa-f]{6})\``).exec(text)![1]!;
  const lost = sheets.filter(({ text }) => contrast(value(text, "Text"), value(text, "Surface")) < 3 || value(text, "Primary") === value(text, "Surface")).map(({ name }) => name);
  const written = texts.get("library.md")!;
  const warned = [...(/In (`bold`[^.]*) text or action/.exec(written)?.[1] ?? "").matchAll(/`([a-z]+)`/g)].map((match) => match[1]!);
  expect(warned.toSorted()).toEqual(lost.toSorted());
  expect(sheets.filter(({ text }) => value(text, "Primary") === "#3B82F6")).toHaveLength(17);
  expect(written).toContain("Seventeen share the same blue");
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

/** Runs the guard over files with the given texts and returns "line rule" for each finding. */
function guard(files: Record<string, string>, ...args: string[]) {
  const folder = mkdtempSync(join(dir, "guard-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(folder, name, ".."), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const done = spawnSync("node", [join(skill, "scripts", "draft-guard.mjs"), "--json", ...(args.length > 0 ? args : ["."])], { encoding: "utf8", cwd: folder, timeout: 15_000 });
  const found = done.stdout ? (JSON.parse(done.stdout) as { file: string; line: number; column: number; rule: string; excerpt: string }[]) : [];
  return { code: done.status, error: done.stderr, found, short: found.map(({ line, rule }) => `${line} ${rule}`) };
}

test("a colored line on one side is found in every way of writing it", () => {
  const sheet = [
    ".a { border-left: 4px solid #6366f1 }",
    ".b { border-inline-start-width: 3px; border-inline-start-color: hsl(262 83% 58%) }",
    ".c::before { content: ''; inset: 0 auto 0 0; width: 4px; background: #10b981 }",
    ".d { box-shadow: 0 1px 2px #0002, inset 0 -3px 0 oklch(0.6 0.2 250) }",
    ".e { background: linear-gradient(to right, crimson 4px, #fff 4px) }",
    ".f { background: linear-gradient(90deg, #fff calc(100% - 6px), var(--accent) calc(100% - 6px)) }",
    ".g { border-top: 2px solid; border-image: linear-gradient(red, blue) 1 }",
    "@media (min-width: 40em) { .h { border-left: 0.25rem solid color-mix(in oklab, var(--accent) 60%, transparent) } }",
    ".i { @apply p-4 border-l-4 border-sky-500 }",
  ];
  expect(guard({ "a.css": sheet.join("\n") }).short).toEqual(["1 edge-stripe", "2 edge-stripe", "3 pseudo-bar", "4 inset-shadow-stripe", "5 gradient-stripe", "6 gradient-stripe", "7 edge-stripe", "8 edge-stripe", "9 edge-stripe"]);
  expect(guard({ "a.scss": "// it's a note {\n.card {\n  &.late {\n    border-left: 4px solid $x;\n    border-left-color: red;\n  }\n}" }).short).toEqual(["4 edge-stripe"]);
  const component = [
    'export const A = ({ on }: P) => <>',
    '<div className={cn("p-4", on && "border-l-4 border-l-primary")} />',
    '<div style={{ fontFamily: "a, b", borderLeft: on ? "4px solid #ef4444" : "none" }} />',
    '<p className="relative before:absolute before:inset-y-0 before:w-1 before:bg-rose-500">x</p>',
    '<Row icon={<i className="shadow-[inset_3px_0_0_0_#f59e0b]" />} />',
    '</>;',
    'export const look = cva("rounded p-6 border-l-4 border-(--accent)");',
    'const Box = styled.div`padding: ${({ t }) => t.s[4]}px; border-left: 4px solid #2563eb;`;',
    'const row = `<li class="${on ? "x" : ""}" style="border-left:4px solid red">${on}</li>`;',
  ];
  expect(guard({ "a.tsx": component.join("\n") }).short).toEqual(["2 edge-stripe", "3 edge-stripe", "4 pseudo-bar", "5 inset-shadow-stripe", "7 edge-stripe", "8 edge-stripe", "9 edge-stripe"]);
  expect(guard({ "a.vue": `<template>\n<div :class="{ 'border-l-4 border-red-500': late }" />\n<div :style="{ borderLeft: '4px solid red' }" />\n</template>\n<style>\n.q { border-left: 5px solid teal }\n</style>` }).short).toEqual(["2 edge-stripe", "3 edge-stripe", "6 edge-stripe"]);
});

test("what stands around a line does not hide it", () => {
  const nested = [".card {", "  border-radius: 9px; // not } here", "  @media (width > 9em) { border-left: 4px solid red }", "  &.on { border: 2px solid red }", "}"];
  expect(guard({ "a.scss": nested.join("\n") }).short).toEqual(["3 edge-stripe", "4 accent-outline"]);
  const component = ['const quote = /["`]/; export const A = () => <p style={{ boxShadow: "inset 4px 0 0 red, 0 1px 2px #000" }}>Seamless</p>;', 'const B = () => <p style={{ color: "red", borderLeft: on ? "none" : "4px solid red" }} />;'];
  expect(guard({ "a.tsx": component.join("\n") }).short).toEqual(["1 inset-shadow-stripe", "1 promo-copy", "2 edge-stripe"]);
  expect(guard({ "a.html": "<script>\nbox.innerHTML = '<p class=\"border-l-4 border-red-500\">🚀</p>'\n</script>" }).short).toEqual(["2 edge-stripe", "2 emoji-icon"]);
  expect(guard({ "a.css": ":root { --sun: #f60 }", "b.css": ".x { border-left: 4px solid var(--sun) }" }).short).toEqual(["1 edge-stripe"]);
});

test("neutral lines, the keyboard's focus, wrong fields, tables and plain gradients are left alone", () => {
  const fine = [
    "blockquote { border-left: 3px solid #d4d4d8 } .t { border-bottom: 1px solid red }",
    ".a:focus-visible { border-left: 3px solid red } input { border-bottom: 2px solid red } .f[aria-invalid='true'] { border-left: 2px solid red }",
    "table td.now { border-left: 3px solid blue } .u { border-left: 2px solid var(--unheard) }",
    ".h { border-radius: 9px; background: linear-gradient(135deg, #6366f1, #a855f7) } .s { background: linear-gradient(to right, #6366f1 40px, #fff 40px) }",
    ".g { background: linear-gradient(red 1px, transparent 1px); background-size: 28px 28px }",
    ".o { border-radius: 6px; border: 1px solid red } .sq { border: 2px solid red }",
    "@keyframes in { from { border-left: 4px solid red } } .n { box-shadow: inset 4px 0 6px red }",
    ".m::after { width: 120px; top: 0; bottom: 0; background: red }",
  ];
  expect(guard({ "a.css": fine.join("\n"), "b.tsx": 'export const B = () => <td className="border-l-4 border-red-500 focus-visible:ring-2">a</td>;' })).toMatchObject({ code: 0, found: [] });
});

test("an outline counts on round cards only, and the corner may come from another file", () => {
  expect(guard({ "base.css": ".card { border-radius: 12px }", "more.css": "\n.card.on { border: 2px solid #f97316 }\n.box { border: 2px solid #f97316 }" }).found).toMatchObject([{ file: "more.css", line: 2, rule: "accent-outline" }]);
  expect(guard({ "a.html": '<div class="rounded-xl ring-2 ring-indigo-500"></div>\n<div class="rounded-none border-2 border-indigo-500"></div>\n<div class="rounded" style="border:2px solid red"></div>' }).short).toEqual(["1 accent-outline", "3 accent-outline"]);
});

test("the value of a color says more than its name, first in the same file and then in the others", () => {
  const line = (name: string) => `.x { border-left: 4px solid var(--${name}) }`;
  expect(guard({ "a.css": `:root { --accent: #222 }\n${line("accent")}` }).found).toEqual([]);
  expect(guard({ "a.css": `:root { --sun: #f60 }\n${line("sun")}` }).short).toEqual(["2 edge-stripe"]);
  expect(guard({ "a.css": `:root { --ink: #111 }\n.night { --ink: #ffd166 }\n${line("ink")}` }).found).toEqual([]);
  expect(guard({ "a/a.css": `:root { --brand: #333 }\n${line("brand")}`, "b/b.css": ":root { --brand: #f0f }", "b/c.css": line("brand") }).found).toMatchObject([{ file: "b/c.css" }]);
  expect(guard({ "a.css": ":root { --a: var(--b); --b: var(--a) }\n.x { border-left: 4px solid var(--a) }" }).code).toBe(0);
});

test("advertising, emoji, empty badges and boasting numbers are found where people read them", () => {
  const page = [
    "<h1>Seamlessly manage reports</h1><p>한눈에 보는 매출</p>",
    "<li>✅ Fast</li><p>Launch &#x1F680; today</p>",
    '<span class="badge">New</span> <span class="chip chip--x">✨ AI-powered</span>',
    '<div class="stat"><b>10x</b></div><div class="kpi-card"><p><b>24/7</b></p></div>',
    '<input placeholder="Supercharge your search"> <button aria-label="🚀 Go">Go</button>',
  ];
  expect(guard({ "a.html": page.join("\n") }).short).toEqual(["1 promo-copy", "1 promo-copy", "2 emoji-icon", "2 emoji-icon", "3 decorative-badge", "3 emoji-icon", "3 decorative-badge", "4 vanity-stat", "4 vanity-stat", "5 promo-copy", "5 emoji-icon"]);
  expect(guard({ "a.tsx": 'export const A = () => <main><Badge>New</Badge><Stat value="500+" /><p>{"Effortless"}</p></main>;' }).short).toEqual(["1 decorative-badge", "1 vanity-stat", "1 promo-copy"]);
  const quiet = [
    '<p>Unlock your account.</p><span class="badge" data-status="unread">New</span><span class="badge">3</span>',
    '<div class="stat">42%</div><p>24/7</p><pre>Supercharge 🚀</pre><div hidden><p>Seamless</p></div>',
    '<script>const a = "Unlock the power 🚀"; if (a<b && b>c) { a = /[<p>]"/ }</script><template><p>Seamless</p></template><!-- 한눈에 -->',
  ];
  expect(guard({ "a.html": quiet.join("\n"), "b.tsx": "export const n: Array<string> = ['Seamless'];\nexport const f = <T,>(x: T[]) => x[0];\ntype G = <T>(x: T) => T;\nexport const P = () => <p>Don't {x < 3 ? 1 : 2}</p>;" }).found).toEqual([]);
});

test("built folders and minified files are left out; nothing to read is not the same as nothing found", () => {
  const bad = ".x { border-left: 4px solid red }";
  expect(guard({ "dist/a.css": bad, "node_modules/a/a.css": bad, "a.min.css": bad, "ok.css": "a { color: red }" })).toMatchObject({ code: 0, found: [] });
  expect(guard({ "a.css": bad }).code).toBe(1);
  for (const [target, said] of [["notes.txt", "nothing in it"], ["gone.css", "ENOENT"], ["--fix", "usage"]] as const) {
    const { code, error } = guard({ "notes.txt": bad }, target);
    expect(code).toBe(2);
    expect(error).toContain(said);
  }
});

test("files made to be hard do not stop the guard", () => {
  const files = { "a.tsx": "<a>".repeat(30_000), "b.tsx": "`${".repeat(30_000), "c.vue": "<template>" + "{{ ".repeat(20_000), "d.css": ".a:not(".repeat(10_000), "e.scss": ".a, .b { ".repeat(40) + "border-left: 4px solid red" + "}".repeat(40), "f.html": `<p class=stat>${"1,111".repeat(20_000)}</p>` };
  const { error, short } = guard(files);
  expect(error).toBe("");
  expect(short).toEqual(["1 edge-stripe"]);
}, 20_000);
