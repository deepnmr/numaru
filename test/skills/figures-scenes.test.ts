import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browserExecutable } from "../browser/support.ts";
// @ts-expect-error the picture tools are plain JavaScript without type declarations
import { launch } from "../../skills/visual-qa/scripts/browser.mjs";
// @ts-expect-error the picture tools are plain JavaScript without type declarations
import { judge } from "../../skills/visual-qa/scripts/scroll.mjs";

process.env.NUMARU_BROWSER ??= browserExecutable();

const skills = fileURLToPath(new URL("../../skills/", import.meta.url));
const text = (path: string) => readFileSync(join(skills, path), "utf8");
const start = (path: string) => /```html\n([\s\S]*?)```/.exec(text(path))![1]!;

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-figures-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Finding = { kind: string; text: string };
type Picture = { file: string; kind: string; pixels: string; width: number; texts: number };
type View = { width: number; textsSampled: number; textsNotSampled: number; layers: { travel: number }[] };
type Report = { problems: Finding[]; defects: Finding[]; pictures: Picture[]; views: View[]; note: string };
function run(script: string, ...args: string[]) {
  const done = spawnSync("node", [join(skills, script), ...args], { encoding: "utf8", cwd: dir, timeout: 90_000 });
  return { code: done.status, error: done.stderr, out: done.stdout, value: done.stdout.startsWith("{") ? (JSON.parse(done.stdout) as Report) : undefined };
}
function page(name: string, html: string) {
  writeFileSync(join(dir, name), html);
  return join(dir, name);
}
const kinds = (found: Finding[]) => [...new Set(found.map((item) => item.kind))].sort();

test("the figure of the reference is drawn at its fixed size, and its narrow drawing keeps less", () => {
  const { code, value } = run("visualize/scripts/figure.mjs", page("figure.html", start("visualize/references/figure.md")), "--narrow", "390x520");
  expect(value!.problems).toEqual([]);
  expect(code).toBe(0);
  expect(value!.pictures.map((picture) => [picture.kind, picture.pixels])).toEqual([
    ["wide", "1920x1280"],
    ["narrow", "780x1040"],
  ]);
  for (const picture of value!.pictures) expect(readFileSync(picture.file).readUInt32BE(16)).toBe(picture.width * 2);
  expect(value!.pictures[1]!.texts).toBeLessThan(value!.pictures[0]!.texts);
  expect(existsSync(join(dir, "figure.json"))).toBe(true);
}, 90_000);

test("a figure that fetches, spills, or is only shrunk for the phone is named; an SVG's letters are measured as drawn", () => {
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:15px sans-serif}.wide{width:1200px}</style>
    <img src="https://cdn.example.com/logo.png" alt=""><p class="wide">A line that is wider than its canvas</p><p style="font-size:9px">fine print</p>`;
  const spilled = run("visualize/scripts/figure.mjs", page("bad.html", html));
  expect(spilled.code).toBe(1);
  expect(kinds(spilled.value!.problems)).toEqual(["canvas", "network", "small"]);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 640"><rect width="960" height="640" fill="#fff"/><text x="40" y="80" font-size="24">Title</text><text x="40" y="140" font-size="14">a label</text></svg>`;
  const wide = run("visualize/scripts/figure.mjs", page("figure.svg", svg));
  expect([wide.code, wide.value!.problems]).toEqual([0, []]);
  const shrunk = run("visualize/scripts/figure.mjs", page("figure.svg", svg), "--narrow", "390x260");
  expect(shrunk.code).toBe(1);
  expect(shrunk.value!.problems.map((problem) => problem.kind)).toEqual(["small", "small"]);
  expect(shrunk.value!.problems[0]!.text).toContain("narrow 390x260");

  const hidden = run("visualize/scripts/figure.mjs", page("hidden.html", `<!doctype html><meta charset="utf-8"><div aria-hidden="true" style="font:8px sans-serif">a label the picture still shows</div>`));
  expect([hidden.code, kinds(hidden.value!.problems)]).toEqual([1, ["small"]]);

  for (const args of [[], ["missing.html"], [join(dir, "figure.svg"), "--size", "10x10"], [join(dir, "figure.svg"), "--scale", "7"], [join(dir, "figure.svg"), "--out", join(dir, "figure.jpg")]]) expect(run("visualize/scripts/figure.mjs", ...args).code).toBe(2);
}, 120_000);

test("the visualize skill sends documents and decks to the figure and leaves the reply page as it was", () => {
  const skill = text("visualize/SKILL.md");
  expect(skill).toContain("references/figure.md");
  expect(skill).toContain("DIR/scripts/figure.mjs");
  for (const kept of ["--widths 720,390 --themes light,dark", "**The host's theme.**", "**Scripts optional.**"]) expect(skill).toContain(kept);
});

test("the tool screen of the reference passes the guard and the measurement, and its filters are 3 by 2 on a phone", async () => {
  const file = page("tool.html", start("frontend/references/tool-screens.md"));
  expect(run("frontend/scripts/draft-guard.mjs", file).code).toBe(0);
  const measured = run("visual-qa/scripts/measure.mjs", file);
  expect([measured.code, measured.value!.defects]).toEqual([0, []]);

  const browser = await launch();
  try {
    for (const [width, columns, rows] of [
      [390, 3, 2],
      [320, 3, 2],
      [1440, 6, 1],
    ] as const) {
      for (const colorScheme of ["light", "dark"] as const) {
        const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme });
        const view = await context.newPage();
        await view.goto(`file://${file}`);
        const seen: { lefts: number; tops: number; least: number; ground: string; wide: number } = await view.evaluate(() => {
          const boxes = [...document.querySelectorAll(".segments button")].map((button) => button.getBoundingClientRect());
          return { lefts: new Set(boxes.map((box) => Math.round(box.left))).size, tops: new Set(boxes.map((box) => Math.round(box.top))).size, least: Math.min(...boxes.flatMap((box) => [box.width, box.height])), ground: getComputedStyle(document.body).backgroundColor, wide: document.documentElement.scrollWidth };
        });
        expect([width, seen.lefts, seen.tops]).toEqual([width, columns, rows]);
        expect(seen.least).toBeGreaterThanOrEqual(44);
        expect(seen.wide).toBeLessThanOrEqual(width);
        expect(seen.ground).toBe(colorScheme === "dark" ? "rgb(17, 20, 24)" : "rgb(255, 255, 255)");
        await view.click(".segments button:nth-child(5)");
        expect(await view.getAttribute(".segments button:nth-child(5)", "aria-pressed")).toBe("true");
        expect(await view.getAttribute(".segments button:nth-child(1)", "aria-pressed")).toBe("false");
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}, 120_000);

test("the scene of the reference comes back exactly, has three speeds, stands still on request and is free of the guard's findings", () => {
  const file = page("scene.html", start("frontend/references/parallax.md"));
  expect(run("frontend/scripts/draft-guard.mjs", file).code).toBe(0);
  const { code, value } = run("visual-qa/scripts/scroll.mjs", file, "--out", join(dir, "stops"));
  expect(value!.defects).toEqual([]);
  expect(code).toBe(0);
  expect(value!.views.map((view) => view.width)).toEqual([390, 720]);
  for (const view of value!.views) {
    const [far, mid, near] = view.layers.map((layer) => layer.travel) as [number, number, number];
    expect(far).toBeGreaterThan(0);
    expect(mid / far).toBeCloseTo(3, 1);
    expect(near / far).toBeCloseTo(6, 1);
    expect(view.textsSampled).toBeGreaterThan(0);
    expect(view.textsNotSampled).toBe(0);
  }
  expect(existsSync(join(dir, "stops", "390-0_5.png"))).toBe(true);
  expect(value!.note).toContain("sample");
}, 120_000);

test("a scene that adds up steps, ignores reduced motion, shows a bare edge, scrolls sideways or puts pale text on the picture is named", () => {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
      body{margin:0;background:#dfe9f3} .stage{position:fixed;inset:0;overflow:hidden} .layer{position:absolute;inset:0}
      .far{background:#e8eef4} .near{background:linear-gradient(#e8eef4 60%,#c9d6e2 60%)} main{position:relative} section{height:100vh}
      p{margin:0;padding:40vh 16px 0;color:#f4f6f8;font:16px sans-serif} .wide{width:900px;height:1px}
    </style>
    <div class="stage" data-scroll-stage><div class="layer far" data-scroll-layer="far"></div><div class="layer near" data-scroll-layer="near"></div></div>
    <main><section><p>Pale words on the picture</p></section><section><div class="wide"></div></section><section></section></main>
    <script>
      let [last, far, near] = [0, 0, 0];
      const layers = document.querySelectorAll("[data-scroll-layer]");
      addEventListener("scroll", () => {
        const step = scrollY - last; last = scrollY;
        far = Math.max(-40, far - step * 0.05); near = Math.max(-90, near - step * 0.3);
        layers[0].style.transform = "translateY(" + far + "px)"; layers[1].style.transform = "translateY(" + near + "px)";
      });
    </script>`;
  const { code, value } = run("visual-qa/scripts/scroll.mjs", page("bad.html", html), "--widths", "390");
  expect(code).toBe(1);
  expect(kinds(value!.defects)).toEqual(["contrast sample", "not reversible", "reduced motion", "sideways", "uncovered"]);

  const flat = html.replace("step * 0.3", "step * 0.05").replace("-90", "-40");
  expect(kinds(run("visual-qa/scripts/scroll.mjs", page("flat.html", flat), "--widths", "390").value!.defects)).toContain("no depth");

  const sticky = start("frontend/references/parallax.md").replace(".stage { position: fixed; inset: 0;", ".stage { position: sticky; inset-block-start: 0;").replace("main { position: relative; }", "main { position: relative; margin-block-start: -100lvh; } body::after { content: ''; display: block; block-size: 60lvh; }").replace("color: var(--quiet); }", "color: oklch(0.42 0.02 250); }");
  expect(sticky).toContain("position: sticky");
  const stuck = run("visual-qa/scripts/scroll.mjs", page("sticky.html", sticky), "--widths", "390");
  expect([stuck.code, stuck.value!.defects, stuck.value!.views[0]!.textsNotSampled]).toEqual([0, [], 0]);

  const none = run("visual-qa/scripts/scroll.mjs", page("none.html", "<!doctype html><p>no scene here</p>"), "--widths", "390");
  expect([none.code, kinds(none.value!.defects)]).toEqual([2, ["no scene"]]);
  const shrinking = html.replace("</script>", "addEventListener('scroll', () => scrollY > 100 && layers[1].remove());</script>");
  const shrunk = run("visual-qa/scripts/scroll.mjs", page("shrinking.html", shrinking), "--widths", "390");
  expect([shrunk.code, kinds(shrunk.value!.defects)]).toEqual([2, ["no scene"]]);
  for (const args of [[], ["missing.html"], [join(dir, "bad.html"), "--stops", "0.5"], [join(dir, "bad.html"), "--widths", "9"]]) expect(run("visual-qa/scripts/scroll.mjs", ...args).code).toBe(2);
}, 120_000);

test("the verdict on a scene follows from the positions alone", () => {
  const stage = { left: 0, top: 0, right: 390, bottom: 844 };
  const at = (far: number, near: number, wide = 390) => ({ way: 1000, wide, stage, layers: [{ name: "far", cover: true, left: 0, top: far, right: 390, bottom: 944 + far }, { name: "near", cover: false, left: 0, top: near, right: 390, bottom: 1444 + near }] });
  const good = { down: [at(0, 0), at(-100, -600)], back: [at(0, 0), at(-100, -600)], jump: { stop: 1, at: 1, seen: at(-100, -600) }, weak: [], sampled: 0 };
  const still = { down: [at(0, 0), at(0, 0)], back: [at(0, 0), at(0, 0)], weak: [], sampled: 0 };
  expect(judge(390, [0, 1], good, still)).toEqual([]);
  expect(judge(390, [0, 1], { ...good, back: [at(0.4, 0), at(-100, -600)] }, still)).toEqual([]);
  expect(kinds(judge(390, [0, 1], { ...good, back: [at(-3, 0), at(-100, -600)] }, still))).toEqual(["not reversible"]);
  expect(kinds(judge(390, [0, 1], { ...good, down: [at(0, 0), at(-101, -600)], back: [at(0, 0), at(-101, -600)], jump: { stop: 1, at: 1, seen: at(-101, -600) } }, still))).toEqual(["uncovered"]);
  expect(kinds(judge(390, [0, 1], good, { ...still, down: [at(0, 0), at(0, -12)] }))).toEqual(["reduced motion"]);
  expect(kinds(judge(390, [0, 1], { ...good, down: [at(0, 0), at(-100, -600, 400)] }, still))).toEqual(["sideways"]);
  expect(judge(390, [0, 1], { ...good, jump: { stop: 1, at: 1, seen: at(-100, -590) } }, still).map((defect: Finding) => defect.text)).toEqual([expect.stringContaining("after a jump to 1: 10px away")]);
  const hiddenNear = (seen: ReturnType<typeof at>) => ({ ...seen, layers: [seen.layers[0]!, { ...seen.layers[1]!, left: 0, top: 0, right: 0, bottom: 0 }] });
  expect(judge(390, [0, 1], good, { ...still, down: [hiddenNear(at(0, 0)), hiddenNear(at(0, 0))] })).toEqual([]);
  expect(kinds(judge(390, [0, 1], good, { ...still, down: [hiddenNear(at(0, 0)), at(0, -40)] }))).toEqual(["reduced motion"]);
  const scrolledAway = (seen: ReturnType<typeof at>) => ({ ...seen, stage: { ...stage, top: -300, bottom: 544 }, layers: seen.layers.map((layer) => ({ ...layer, top: layer.top - 300, bottom: layer.bottom - 300 })) });
  expect(judge(390, [0, 1], { ...good, down: [at(0, 0), scrolledAway(at(-100, -600))], back: [at(0, 0), scrolledAway(at(-100, -600))], jump: { stop: 1, at: 1, seen: scrolledAway(at(-100, -600)) } }, { ...still, down: [at(0, 0), scrolledAway(at(0, 0))] })).toEqual([]);
});

test("frontend and visual-qa lead to the two new texts, and the scene stays optional and offline", () => {
  const frontend = text("frontend/SKILL.md");
  expect(frontend).toContain("`DIR/references/tool-screens.md`");
  expect(frontend).toContain("`DIR/references/parallax.md`");
  expect(text("visual-qa/SKILL.md")).toContain("DIR/scripts/scroll.mjs");
  const scene = text("frontend/references/parallax.md");
  expect(scene).toContain("Optional");
  expect(scene).toContain("no image model, no key, no package");
  expect(scene).not.toMatch(/https?:\/\//);
  const tool = text("frontend/references/tool-screens.md");
  for (const kept of ["3 by 2", "44", "both themes"]) expect(tool).toContain(kept);
});

test("large-research tells what was read from what was summarized or inferred, and closes with what stayed open", () => {
  const skill = text("large-research/SKILL.md");
  for (const mark of ["**read**", "**summary**", "**inferred**"]) expect(skill).toContain(mark);
  for (const rule of ["cases at its edge", "budget", "Two sentences", "**Unresolved**", "the source wins"]) expect(skill).toContain(rule);
  expect(skill.split("\n").length).toBeLessThanOrEqual(120);
});
