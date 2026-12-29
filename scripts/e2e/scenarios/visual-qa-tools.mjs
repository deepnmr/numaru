// The scripts of the visual-qa skill with a real browser: a page that is too wide for a phone, dark in the dark theme,
// with a panel that opens, and a list whose requests are held, refused, dropped and sent twice. Then the screen of a terminal program becomes a picture.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { configure } from "../browser-support.mjs";
import { check, equal, exec, repoRoot } from "../lib.mjs";

const page = `<!doctype html><meta name="viewport" content="width=device-width"><title>t</title>
<style>:root{color-scheme:light dark}body{margin:0;height:2000px;background:#fff}@media(prefers-color-scheme:dark){body{background:#000}}
#wide{width:600px;height:10px}#panel{height:0;background:red;transition:height .3s}#panel.open{height:300px}
@media(prefers-reduced-motion:reduce){#panel{transition:none}}</style>
<div id="wide"></div><button id="menu" onclick="document.querySelector('#panel').classList.add('open')">Menu</button><div id="panel"></div>
<script>console.error("told on purpose")</script>`;

// Its head is weak in the dark theme only, a rule of the page forbids styles from outside, and the rows come late.
const strict = `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>s</title><link rel="stylesheet" href="/strict.css"><h1>Rows</h1><p id="head">Name and role</p><button>Add</button><script src="/strict.js"></script></html>`;
const strictCss = ":root{color-scheme:light dark}body{margin:0;padding:16px;font:16px/1.5 sans-serif;background:#fff;color:#111}#head{color:#5a6169}button{border:0;padding:8px 16px;background:#114;color:#fff}button:hover{padding:8px 20px}@media(prefers-color-scheme:dark){body{background:#16181b;color:#eee}}";
const strictJs = 'setTimeout(() => document.body.append(Object.assign(document.createElement("h3"), { id: "late", textContent: "Came late" })), 300)';

const list = `<!doctype html><meta name="viewport" content="width=device-width"><title>l</title><style>body{margin:0;background:#fff}#box{height:300px;overflow:auto}#rows{height:900px}</style>
<div id="box"><div id="rows">nothing here</div></div><button id="send" onclick="fetch('/api/send',{method:'POST'})">Send</button><button id="once" onclick="this.disabled=true;fetch('/api/send',{method:'POST'}).then(()=>this.disabled=false)">Once</button>
<script>const rows=document.querySelector("#rows");rows.textContent="loading";rows.style.background="yellow";fetch("/api/rows").then(a=>{if(!a.ok)throw 0;rows.textContent="there";rows.style.background="green"}).catch(()=>{rows.textContent="failed";rows.style.background="red"})</script>`;

export default async function scenario(world) {
  configure(world);
  const settings = JSON.parse(readFileSync(join(world.agentDir(), "layer-data", "numaru", "settings.json"), "utf8"));
  const scripts = join(repoRoot, "skills", "visual-qa", "scripts");
  const env = world.env({ NUMARU_BROWSER: settings.browser.executablePath });
  const node = (script, args) => exec("node", [join(scripts, script), ...args], { cwd: world.work, env, timeoutMs: 120_000 });
  const asked = [];
  const app = createServer((request, response) => {
    response.statusCode = request.url === "/gone" ? 404 : 200;
    response.setHeader("content-type", "text/html");
    if (request.url.startsWith("/api/")) asked.push(`${request.method} ${request.url}`);
    if (request.url.startsWith("/strict")) {
      response.setHeader("content-security-policy", "default-src 'none'; style-src 'self'; script-src 'self'");
      response.setHeader("content-type", { "/strict.css": "text/css", "/strict.js": "text/javascript" }[request.url] ?? "text/html");
      return response.end({ "/strict.css": strictCss, "/strict.js": strictJs }[request.url] ?? strict);
    }
    response.end(request.url === "/list" ? list : page);
  });
  await new Promise((done) => app.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${app.address().port}/`;
  try {
    const run = await node("capture.mjs", ["--out", "shots", "--page", `home=${url}`, "--act", "menu=click:#menu"]);
    equal(run.code, 0, `${run.stderr}${run.stdout.slice(-1500)}`);
    const { captures, problems } = JSON.parse(run.stdout);
    equal(captures.length, 4 * (2 + 6), "two widths and two themes: top, end, and six frames of the panel");
    check(captures.every((file) => existsSync(join(world.work, file))), "every picture is there");
    const sideways = problems.filter((item) => item.kind === "sideways scrolling").map((item) => item.capture);
    equal(sideways, ["home-390-light", "home-390-dark"], "only the phone is too narrow");
    check(problems.some((item) => item.text === "told on purpose"), "errors of the page are told");
    const compare = async (a, b) => JSON.parse((await node("visual-qa.mjs", ["image-diff", `shots/home-${a}.png`, `shots/home-${b}.png`])).stdout);
    const themes = await compare("1440-light-top", "1440-dark-top");
    equal(themes.actual, { width: 1440, height: 900 }, "size of the desktop picture");
    check(themes.diffRatio > 0.9, `light and dark differ: ${themes.summary}`);
    equal((await compare("390-light-top", "390-light-end")).reference.width % 390, 0, "the phone has whole pixels per point");
    check((await compare("1440-light-menu-rest", "1440-light-menu-settled")).diffRatio > 0.2, "the panel opened");
    check((await compare("1440-light-menu-mid", "1440-light-menu-settled")).diffRatio > 0.01, "the picture in between shows the motion");
    equal((await compare("1440-light-menu-reduced-mid", "1440-light-menu-reduced-settled")).diffPixels, 0, "with reduced motion it is there at once");
    const gone = await node("capture.mjs", ["--out", "gone", "--page", `x=${url}gone`, "--page", "y=http://127.0.0.1:1/", "--widths", "1440", "--themes", "light"]);
    equal(gone.code, 1, "a page that cannot be reached is a failure");
    check(gone.stdout.includes('"404"') && gone.stdout.includes("not captured"), gone.stdout);

    const flows = ["rows=held:/api/rows", "refused=failed:/api/rows", "lost=dropped:/api/rows", "send=twice:/api/send on #send", "once=twice:/api/send on #once"].flatMap((flow) => ["--flow", flow]);
    const flowing = await node("capture.mjs", ["--out", "flows", "--page", `list=${url}list`, "--widths", "1440", "--themes", "light", "--scale", "2", ...flows]);
    equal(flowing.code, 0, `${flowing.stderr}${flowing.stdout.slice(-1500)}`);
    const told = JSON.parse(flowing.stdout);
    equal(told.requests.map(({ case: kind, sent }) => [kind, sent.length]), [["held", 1], ["failed", 1], ["dropped", 1], ["twice", 2], ["twice", 1]], "the requests that left");
    equal(told.problems.filter((item) => item.kind === "sent twice").map((item) => item.capture), ["list-1440-light-send"], "the button without a guard is told, the other is not");
    equal(asked.filter((item) => item === "POST /api/send").length, 3, "held requests reach the server afterwards");
    equal(told.scrolling, [{ capture: "list-1440-light", elements: ["div#box"] }], "what scrolls");
    const state = async (a, b) => JSON.parse((await node("visual-qa.mjs", ["image-diff", `flows/list-1440-light-${a}.png`, `flows/list-1440-light-${b}.png`])).stdout);
    equal((await state("rows-settled", "top")).actual, { width: 2880, height: 1800 }, "two pixels per point");
    equal((await state("rows-settled", "top")).diffPixels, 0, "after the answer it is the usual page");
    equal((await state("refused-failed", "lost-dropped")).diffPixels, 0, "refused and lost look alike here");
    for (const [a, b] of [["rows-pending", "rows-settled"], ["rows-pending", "refused-failed"], ["refused-failed", "rows-settled"]]) check((await state(a, b)).diffRatio > 0.2, `${a} and ${b} differ`);
    const wrong = await node("capture.mjs", ["--out", "wrong", "--page", `list=${url}list`, "--widths", "1440", "--themes", "light", "--flow", "x=held:/api/other"]);
    equal(wrong.code, 1, "a case that was not tried is a failure");
    check(wrong.stdout.includes("flow failed") && wrong.stdout.includes("/api/other"), wrong.stdout);

    const numbers = await node("measure.mjs", [`${url}strict`, "--wait", "#late", "--out", "measure.json"]);
    equal(numbers.code, 1, `defects are a failure: ${numbers.stderr}`);
    const measured = JSON.parse(readFileSync(join(world.work, "measure.json"), "utf8"));
    equal(measured.defects.map(({ kind, at, views }) => [kind, at, views]), [["heading order", "#late", ["390-light", "390-dark", "1440-light", "1440-dark"]], ["contrast", "#head", ["390-dark", "1440-dark"]], ["state box", "button", ["1440-light"]]], "what the pictures do not show");
    const paired = await node("pair.mjs", ["flows/list-1440-light-rows-pending.png", "flows/list-1440-light-rows-settled.png", "pair.png", "--title", "list, 1440"]);
    equal(paired.code, 0, paired.stderr);
    const [pair] = [JSON.parse((await node("visual-qa.mjs", ["image-diff", "pair.png", "pair.png"])).stdout).actual];
    check(pair.width === 2 * 2880 + 72 && pair.height > 1800, `both pictures at full size: ${JSON.stringify(pair)}`);
  } finally {
    app.closeAllConnections();
    await new Promise((done) => app.close(done));
  }

  const shown = await node("terminal.mjs", ["--out", "tui", "--cols", "20", "--rows", "4", "--", "printf", "\\033[41m한글\\033[0m ok"]);
  equal(shown.code, 0, shown.stderr);
  equal(readFileSync(join(world.work, "tui", "terminal.txt"), "utf8"), "한글 ok\n", "the screen as text");
  world.script([
    { match: "draw it", times: 1, toolCalls: [{ name: "html_render", arguments: { path: "tui/terminal.html", width: 300, height: 120 } }] },
    { onTool: ".", text: "$RESULT" },
  ]);
  const drawn = await world.ask("draw it");
  equal(drawn.code, 0, drawn.stderr);
  check(drawn.events.some((event) => event.type === "tool_execution_end" && event.toolName === "html_render" && !event.isError), `the screen becomes a picture: ${drawn.answer}`);
}
