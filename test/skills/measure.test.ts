import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { browserExecutable } from "../browser/support.ts";

process.env.NUMARU_BROWSER ??= browserExecutable();
const script = fileURLToPath(new URL("../../skills/visual-qa/scripts/measure.mjs", import.meta.url));

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-measure-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Item = { kind: string; at: string; text: string; views: string[] };
type Report = { defects: Item[]; look: Item[]; measured: { controls: number; notSeen: Record<string, number> }[]; failed: { reason: string }[] };
const head = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>t</title>';
function measure(body: string, ...args: string[]) {
  writeFileSync(join(dir, "page.html"), head + body);
  const done = spawnSync("node", [script, join(dir, "page.html"), ...(args.length ? args : ["--widths", "1000", "--themes", "light", "--reflow", "none"])], { encoding: "utf8", timeout: 60_000 });
  const report = done.stdout ? (JSON.parse(done.stdout) as Report) : undefined;
  const of = (kind: string) => report!.defects.filter((item) => item.kind === kind).map((item) => item.at);
  return { code: done.status, error: done.stderr, report: report!, of };
}
const basic = "<style>:root{color-scheme:light dark}body{margin:0;padding:16px;font:16px/1.5 sans-serif;background:#fff;color:#111}</style>";

test("contrast is taken from what lies behind the letters, whatever draws it", () => {
  const { of, report } = measure(`${basic}<style>div{padding:8px}
    #grade{background:linear-gradient(#000,#222);color:#fff}#under{position:relative;color:#888}#under::before{content:"";position:absolute;inset:0;background:#777;z-index:-1}#under{z-index:0}
    #fade{opacity:.4}#button{opacity:.5;background:#000;color:#fff}#clip{background:linear-gradient(90deg,#eee,#ddd);background-clip:text;-webkit-text-fill-color:transparent}
    #photo{background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Crect width='9' height='9' fill='%23333'/%3E%3C/svg%3E");color:#444}
    #new{color:oklch(0.8 0 0)}#same{color:#fff}#large{font-size:24px;color:#888}#edge{color:#767676}#field::placeholder{color:#bbb;opacity:1}</style>
    <div id="grade">white on dark</div><div id="under">grey on a drawn ground</div><div id="fade">faded away</div><div id="button">fades with its ground</div><div id="clip">letters of a gradient</div>
    <div id="photo">on a picture</div><div id="new">newer color</div><div id="same">not to be seen</div><div id="large">large grey</div><div id="edge">just enough</div>
    <div><input id="field" placeholder="like this"><button disabled style="color:#ccc;background:#ddd">Off</button></div>
    <svg width="200" height="30"><text id="label" x="0" y="20" fill="#ccc">label of a chart</text></svg>
    <div style="position:relative;color:#ddd">covered<b style="position:absolute;inset:0;background:#fff;color:#111;font-weight:400">cover</b></div>`);
  const expected = ["#under", "#fade", "#button", "#clip", "#photo", "#new", "#same", "#field", "#label"];
  // Pairs of nearly the same ink and ground are one finding, which names the others only by number.
  const told = report.defects.filter((item) => item.kind === "contrast");
  expect(told.reduce((sum, item) => sum + 1 + Number(/and (\d+) more/.exec(item.text)?.[1] ?? 0), 0)).toBe(expected.length);
  for (const at of of("contrast")) expect(expected).toContain(at);
  // Half of black and half of white on white: white on #808080, give or take the rounding of the browser.
  expect(parseFloat(told.find((item) => item.at === "#button")!.text)).toBeCloseTo(3.95, 0);
  expect(told.find((item) => item.at === "#same")!.text).toStartWith("1.00 to 1");
}, 60_000);

test("a theme is judged by itself, and a mark in the page accepts one kind only", () => {
  const { report } = measure(`${basic}<style>p{color:#555}@media(prefers-color-scheme:dark){body{background:#111}}</style><p id="a">Weak in the dark</p><h1>One</h1><h3 data-measure-ok="contrast">Three</h3>`, "--widths", "1000", "--reflow", "none");
  expect(report.defects.filter((item) => item.kind === "contrast").map((item) => [item.at, item.views])).toEqual([["#a", ["1000-dark"]], ["body > h1", ["1000-dark"]]]);
  expect(report.defects.filter((item) => item.kind === "heading order").map((item) => item.views)).toEqual([["1000-light", "1000-dark"]]);
}, 60_000);

test("a control keeps its box in every state; moving and scaling by transform is no change", () => {
  const { of, report } = measure(`${basic}<style>button,a{transition:all .3s;border:0;padding:8px 16px;font:inherit}
    #bold:hover{font-weight:700}#line:focus-visible{border:2px solid}#press:active{padding:8px 18px}#inner{width:200px;text-align:left}#inner:hover{padding-left:24px}
    #scale:hover{transform:scale(1.1) translateY(-2px);color:red;box-shadow:0 2px 4px #000}#ring:focus-visible{outline:3px solid}#card:hover #child{padding:8px 20px}
    #skip{position:absolute;left:-999px}#skip:focus{left:0;padding:20px}#fixed{border:2px solid transparent}#fixed:hover{border-color:red}</style>
    <button id="bold">Bold</button><button id="line">Line</button><button id="press">Press</button><button id="inner">Inner</button><button id="scale">Scale</button><button id="ring">Ring</button>
    <section id="card"><button id="child">Child</button></section><a id="skip" href="#x">Skip</a><button id="fixed">Fixed</button>`);
  expect(of("state box").sort()).toEqual(["button#bold", "button#child", "button#inner", "button#line", "button#press"]);
  expect(report.measured[0]!.controls).toBe(8);
}, 60_000);

test("headings, sizes, lines, cut, spilled and overlapping text", () => {
  const long = "Reading this line takes a while because nobody has limited how far it may run to the right side. ".repeat(4);
  const { of } = measure(`${basic}<style>#cut{width:60px;overflow:hidden;white-space:nowrap}#dots{width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}#scroll{border:1px solid #111;width:60px;overflow:auto;white-space:nowrap}
    #spill{width:60px;border:1px solid #111;white-space:nowrap}#half{height:12px;overflow:hidden}#tight{width:300px;line-height:1.1}#tiny{font-size:9px}#one,#two{position:absolute;top:900px;left:20px}
    .spoken{font-size:8px;position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}h1{font-size:18px}h2{font-size:17px}h6{font-size:16px}</style>
    <h1>First</h1><h2>Second</h2><h4 id="four">Fourth</h4><footer><h6 id="six">Of the footer</h6></footer>
    <p id="long">${long}</p><p id="tight">${long}</p><p id="tiny">Hardly there</p><div id="cut">These words are cut</div><div id="dots">These words are cut</div><div id="scroll">These words are cut</div><div id="spill">These words come out</div>
    <div id="half">Half a line</div><div id="one">One lies here</div><div id="two">Two lies there</div><span class="spoken">Only for screen readers, long enough</span><img id="gone" alt="">`);
  expect(of("heading order")).toEqual(["#four"]);
  expect(of("long lines")).toEqual(["#long"]);
  expect(of("tight lines")).toEqual(["#tight"]);
  expect(of("small")).toEqual(["#tiny"]);
  expect(of("cut").sort()).toEqual(["#cut", "#half"]);
  expect(of("spill")).toEqual(["#spill"]);
  expect(of("overlap")).toEqual(["#one"]);
  expect(of("image")).toEqual(["#gone"]);
  expect(of("flat type")).toEqual(["page"]);
}, 60_000);

test("what the page calls hidden and shows all the same is told", () => {
  const { of } = measure(`${basic}<style>.notice{display:flex}</style><div id="failed" class="notice" hidden>Could not be loaded</div><div id="gone" hidden>Gone</div><dialog id="ask" class="notice">Sure?</dialog><dialog id="shut">Shut</dialog><div id="open" class="notice">Open</div>`);
  expect(of("not hidden")).toEqual(["#failed", "#ask"]);
}, 60_000);

test("the page is tried between phone and desktop, and text that never appears is told from text that waits for scrolling", () => {
  const wide = measure(`${basic}<style>@media(min-width:700px) and (max-width:900px){#plan{width:950px}}</style><h1>Plan</h1><div id="plan">Plan</div>`, "--widths", "390,1440", "--themes", "light");
  expect(wide.report.defects.map((item) => [item.kind, item.at, item.views])).toEqual([["page width", "div#plan", ["768"]]]);
  expect(wide.report.look.map((item) => item.kind)).toContain("long word");
  const text = "Something worth reading. ".repeat(20);
  const waiting = `${basic}<style>.late{opacity:0}.late.in{opacity:1}</style><p>Short.</p><div style="height:2000px"></div><p class="late">${text}</p>`;
  const never = measure(waiting);
  expect([never.of("hidden"), never.report.look.filter((item) => item.kind === "hidden").length]).toEqual([["page"], 0]);
  const scrolled = measure(`${waiting}<script>new IntersectionObserver((seen)=>seen.forEach((item)=>item.isIntersecting&&item.target.classList.add("in"))).observe(document.querySelector(".late"))</script>`);
  expect([scrolled.of("hidden"), scrolled.report.look.filter((item) => item.kind === "hidden").length]).toEqual([[], 1]);
}, 90_000);

test("a sound page has no defects, and what cannot be measured is no success", () => {
  const sound = measure(`${basic}<style>h1{font-size:32px;margin:0}h2{font-size:22px}button{font:inherit;padding:8px 16px;border:1px solid #111;background:#fff;color:#111}button:hover{background:#eee}p{max-width:65ch}</style><h1>Members</h1><h2>Access</h2><p>Three people can open this page.</p><button>Invite</button>`, "--widths", "390,1440", "--themes", "light");
  expect([sound.code, sound.report.defects]).toEqual([0, []]);
  const lost = spawnSync("node", [script, "http://127.0.0.1:1/"], { encoding: "utf8", timeout: 60_000 });
  expect(lost.status).toBe(2);
  expect((JSON.parse(lost.stdout) as Report).failed).toHaveLength(1);
  for (const args of [[], [join(dir, "absent.html")], [join(dir, "page.html"), "--widths", "10"], [join(dir, "page.html"), "--themes", "sepia"], [join(dir, "page.html"), "--what", "x"]]) expect([args.at(-1), spawnSync("node", [script, ...args]).status]).toEqual([args.at(-1), 2]);
}, 60_000);
