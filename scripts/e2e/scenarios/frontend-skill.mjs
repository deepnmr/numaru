// The frontend skill from an installed copy: its command, the material it leads to, its guard over a draft, and its measuring of a running site.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { configure } from "../browser-support.mjs";
import { check, equal, exec } from "../lib.mjs";

const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Tea</title>
<style>:root{--ink:#102030}body{margin:0;color:var(--ink)}main{display:grid;grid-template-columns:1fr}@media(min-width:800px){main{grid-template-columns:200px 1fr}}
button{background:#eee;border:0;border-radius:8px;transition:background-color .1s}button:hover{background:#ccc}button:active{background:#999}
button:focus-visible{outline:2px solid #00f}@keyframes rise{from{opacity:0}}</style>
<main><nav style="height:300px">Menu</nav><section style="height:300px"><h1>Tea</h1><button onclick="location='/clicked'">Buy</button></section></main></html>`;

export default async function scenario(world) {
  configure(world);
  world.script([
    { match: "make a tea shop", times: 1, toolCalls: [{ name: "bash", arguments: { command: "true" } }] },
    { onTool: ".", text: "done" },
  ]);
  const run = await world.ask("/frontend make a tea shop");
  equal(run.code, 0, run.stderr);
  const sent = JSON.stringify(world.modelLog().filter((entry) => entry.kind === "request")[0]);
  const file = /This procedure is ([^"\\]+\/skills\/frontend\/SKILL\.md)/.exec(sent)?.[1];
  check(file, "the command sends the procedure and says where it lies");
  const skill = join(file, "..");
  const library = join(skill, "..", "..", "third-party", "frontend");
  for (const path of ["SOURCES.json", "open-design/linear.app.md", "open-design/LICENSE", "open-design/github.md", "open-design/neobrutalism.md", "taste-copywriting/taste-copywriting.md", "kami/LICENSE", "taste-skill/taste-skill.md", "designpowers/skills/design-debate.md"]) check(existsSync(join(library, path)), `${path} is beside the skill`);
  const found = await exec("python3", ["-B", join(library, "ui-ux-pro-max", "scripts", "search.py"), "wellness", "--domain", "color", "-n", "1"], { cwd: world.work, env: world.env(), timeoutMs: 30_000 });
  check(found.stdout.includes("### Result 1"), `the search answers: ${found.stderr}`);

  const guard = () => exec("node", [join(skill, "scripts", "draft-guard.mjs"), "draft.html"], { cwd: world.work, env: world.env(), timeoutMs: 30_000 });
  writeFileSync(join(world.work, "draft.html"), '<style>.note{border-left:4px solid #c00}</style><p class="note">Late</p>');
  const stopped = await guard();
  equal([stopped.code, stopped.stdout.includes("draft.html:1:14 edge-stripe")], [1, true], `the draft is stopped: ${stopped.stdout}${stopped.stderr}`);
  writeFileSync(join(world.work, "draft.html"), '<style>.note{background:#c001}</style><p class="note">Late</p>');
  equal((await guard()).code, 0, "the repaired one passes");

  const settings = JSON.parse(readFileSync(join(world.agentDir(), "layer-data", "numaru", "settings.json"), "utf8"));
  const asked = [];
  const app = createServer((request, response) => {
    asked.push(request.url);
    response.setHeader("content-type", "text/html");
    response.statusCode = request.url === "/gone" ? 404 : 200;
    response.end(page);
  });
  await new Promise((done) => app.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${app.address().port}/`;
  const measure = (...args) => exec("node", [join(skill, "scripts", "extract.mjs"), ...args], { cwd: world.work, env: world.env({ NUMARU_BROWSER: settings.browser.executablePath }), timeoutMs: 120_000 });
  try {
    const measured = await measure("--url", url, "--out", "site", "--widths", "390,1440");
    equal(measured.code, 0, measured.stderr);
    const { widths, states, problems } = JSON.parse(readFileSync(join(world.work, "site", "extract.json"), "utf8"));
    equal(problems, [], "nothing went wrong");
    equal(widths[1440].variables, { "--ink": "#102030" }, "named values");
    check(widths[1440].values["text color"][0].value === "rgb(16, 32, 48)", "computed color of the text");
    equal([Object.keys(widths[1440].keyframes), widths[1440].breakpoints], [["rise"], ["(min-width: 800px)"]], "motion and widths");
    const columns = (width) => widths[width].areas.find((area) => area.tag === "main").columns;
    equal([columns(390), columns(1440)], ["390px", "200px 1240px"], "the layout at both widths");
    equal([states[0].hover, states[0].press], [{ backgroundColor: "rgb(204, 204, 204)" }, { backgroundColor: "rgb(153, 153, 153)" }], "hover and press");
    check(states[0].focus.outline.includes("rgb(0, 0, 255)"), "focus by keyboard");
    check(!asked.includes("/clicked"), "nothing was clicked");
    check(existsSync(join(world.work, "site", "model-390.png")), "a picture to compare with");
    const gone = await measure("--url", `${url}gone`, "--out", "gone", "--widths", "1440");
    equal(gone.code, 1, "a missing page is a failure");
    check(gone.stdout.includes("status 404"), gone.stdout);
  } finally {
    app.closeAllConnections();
    await new Promise((done) => app.close(done));
  }
}
