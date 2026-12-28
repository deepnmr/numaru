import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browserExecutable } from "../browser/support.ts";

// The skill scripts take NUMARU_BROWSER, as a user may; tests give them the same browser as every other browser test.
process.env.NUMARU_BROWSER ??= browserExecutable();

const skill = fileURLToPath(new URL("../../skills/visualize/", import.meta.url));
const preview = join(skill, "scripts", "preview.mjs");
const texts = new Map([["SKILL.md", readFileSync(join(skill, "SKILL.md"), "utf8")], ...readdirSync(join(skill, "references")).map((name) => [name, readFileSync(join(skill, "references", name), "utf8")] as const)]);
const skeleton = /```html\n([\s\S]*?)```/.exec(texts.get("page.md")!)![1]!;

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-visualize-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Report = { show: { width: number; height: number }; heights: Record<string, number>; pictures: { file: string; scripts: boolean }[]; problems: { kind: string; text: string }[] };
function run(html: string, ...args: string[]) {
  writeFileSync(join(dir, "page.html"), html);
  const done = spawnSync("node", [preview, join(dir, "page.html"), "--out", join(dir, "out"), ...args], { encoding: "utf8", timeout: 60_000 });
  return { code: done.status, error: done.stderr, value: done.stdout ? (JSON.parse(done.stdout) as Report) : undefined };
}

test("every file the skill names is there, and every reference is reachable from it", () => {
  for (const [name, text] of texts) {
    for (const [, path] of text.matchAll(/\]\((?:references\/)?([a-z-]+\.md)\)/g)) expect([name, path, texts.has(path!)]).toEqual([name, path, true]);
    for (const [, path] of text.matchAll(/DIR\/(scripts\/[a-z]+\.mjs)/g)) expect([name, path, existsSync(join(skill, path!))]).toEqual([name, path, true]);
  }
  for (const name of texts.keys()) if (name !== "SKILL.md") expect([name, texts.get("SKILL.md")!.includes(`references/${name}`)]).toEqual([name, true]);
});

test("the skeleton passes: four views and one without scripts, measured to its content", () => {
  const { code, value } = run(skeleton);
  expect(value!.problems).toEqual([]);
  expect(code).toBe(0);
  expect(value!.pictures.map((picture) => picture.file.split("/").at(-1))).toEqual(["720-light.png", "720-dark.png", "390-light.png", "390-dark.png", "720-light-noscript.png"]);
  for (const picture of value!.pictures) expect(existsSync(picture.file)).toBe(true);
  expect(value!.show.width).toBe(720);
  expect(value!.show.height).toBeGreaterThan(100);
  expect(value!.show.height).toBeLessThan(400);
  expect(value!.heights["390-light"]).toBeGreaterThanOrEqual(value!.heights["720-light"]!);
  expect(JSON.parse(readFileSync(join(dir, "out", "preview.json"), "utf8")).show).toEqual(value!.show);
}, 60_000);

test("network, literal colors, own fonts, set tokens, stretched text, clipping, errors and an empty page are all named", () => {
  const html = `<!doctype html><meta charset="utf-8"><style>
    body { color: #333; font-family: Helvetica; background: var(--background, light-dark(#fff, #000)); }
    :root { --chart-1: red; }
    .wide { width: 900px; height: 10px; }
  </style>
  <script src="https://cdn.example.com/chart.js"></script>
  <svg viewBox="0 0 10 10" preserveAspectRatio="none" style="width:100%;height:80px"><text x="1" y="5">label</text><rect fill="#ff0000" width="2" height="2"/></svg>
  <div class="wide"></div>
  <script>console.error("broken query"); document.body.append(Object.assign(document.createElement("p"), { textContent: "drawn late" }));</script>`;
  const { code, value } = run(html, "--widths", "390", "--themes", "dark");
  expect(code).toBe(1);
  const kinds = new Set(value!.problems.map((problem) => problem.kind));
  for (const kind of ["network", "color", "font", "token", "stretch", "width", "console"]) expect([kind, kinds.has(kind)]).toEqual([kind, true]);
  expect(value!.problems.find((problem) => problem.kind === "color" && problem.text.startsWith("#333"))).toBeDefined();
  expect(value!.problems.some((problem) => problem.text.startsWith("#fff"))).toBe(false);
  expect(value!.problems.some((problem) => problem.text.includes("asked for https://cdn.example.com/chart.js"))).toBe(true);

  const late = run(`<!doctype html><body><script>document.body.textContent = "only with scripts"</script></body>`, "--widths", "390", "--themes", "light");
  expect(late.value!.problems).toEqual([{ kind: "noscript", text: "without scripts the page is empty; put the figure in markup or SVG" }]);
}, 60_000);

test("a host's tokens can be put in front, and wrong calls are refused", () => {
  writeFileSync(join(dir, "host.css"), "--chart-2: rgb(1, 2, 3); --background: rgb(250, 250, 250);");
  const { code, value } = run(skeleton, "--widths", "400", "--themes", "light", "--tokens", join(dir, "host.css"));
  expect([code, value!.problems]).toEqual([0, []]);
  expect(run(skeleton, "--widths", "100").code).toBe(2);
  expect(run(skeleton, "--themes", "sepia").error).toContain("light and dark");
  const missing = spawnSync("node", [preview, join(dir, "absent.html")], { encoding: "utf8" });
  expect([missing.status, missing.stderr]).toEqual([2, `${join(dir, "absent.html")}: no such file\n`]);
}, 60_000);
