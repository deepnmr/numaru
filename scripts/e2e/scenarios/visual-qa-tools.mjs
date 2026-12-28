// The scripts of the visual-qa skill with a real browser: a page that is too wide for a phone, dark in the dark theme,
// with a panel that opens. Then the screen of a terminal program becomes a picture.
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

export default async function scenario(world) {
  configure(world);
  const settings = JSON.parse(readFileSync(join(world.agentDir(), "layer-data", "numaru", "settings.json"), "utf8"));
  const scripts = join(repoRoot, "skills", "visual-qa", "scripts");
  const env = world.env({ NUMARU_BROWSER: settings.browser.executablePath });
  const node = (script, args) => exec("node", [join(scripts, script), ...args], { cwd: world.work, env, timeoutMs: 120_000 });
  const app = createServer((request, response) => {
    response.statusCode = request.url === "/gone" ? 404 : 200;
    response.setHeader("content-type", "text/html");
    response.end(page);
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
