// The long text of /bug, the panel with a goal, its ulw-loop run and an unchecked claim, and the footer, on real
// terminals of 80 and 160 columns. No line of the screen may be cut off or run into another.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, repoRoot, scriptLayer } from "../lib.mjs";

const terminal = join(repoRoot, "skills", "visual-qa", "scripts", "terminal.mjs");

export default async function scenario(world) {
  await world.link();
  world.settings({ kibitzer: { enabled: false }, goal: { maxIdleTurns: 1 } });
  world.script([
    {
      match: "^start it$",
      times: 1,
      toolCalls: [
        { name: "goal_set", arguments: { objective: "Make the parser accept trailing commas in every list of the configuration file" } },
        { name: "ulw_loop", arguments: { op: "create", brief: "Trailing commas", goals: [{ title: "Parser", objective: "Accept trailing commas", successCriteria: [{ scenario: "parse a list with a trailing comma", expectedEvidence: "no error" }] }, { title: "Docs", objective: "Say so in the docs", successCriteria: [{ scenario: "read the docs", expectedEvidence: "the rule is there" }] }] } },
      ],
    },
    { onTool: "goal_set|ulw_loop", text: "Done. All tests pass and the parser is fixed for every list of the configuration file." },
  ]);
  const shots = join(world.root, "shots");
  const base = [world.nmrPath, "--layer", scriptLayer, "--trust-layer", "--approve", "--offline", "--model", "script/main"];
  const capture = async (name, cols, steps, args = [], rows = 40) => {
    const out = join(shots, `${name}-${cols}`);
    mkdirSync(out, { recursive: true });
    const flags = steps.flatMap(([kind, text]) => [`--${kind}`, text]);
    const run = await exec("node", [terminal, "--out", out, "--cols", String(cols), "--rows", String(rows), "--timeout", "30", ...flags, "--", ...base, ...args], { cwd: world.work, env: world.env(), timeoutMs: 120_000 });
    equal(run.code, 0, `${name} at ${cols}: ${run.stdout.slice(-400)}${run.stderr.slice(-400)}`);
    const meta = JSON.parse(readFileSync(join(out, "metadata.json"), "utf8"));
    check(meta.missing === null, `${name} at ${cols} waited for "${meta.missing}":\n${readFileSync(join(out, "terminal.txt"), "utf8")}`);
    return { text: readFileSync(join(out, "terminal.txt"), "utf8"), wrapped: meta.wrappedRows ?? [] };
  };
  for (const cols of [80, 160]) {
    const shot = await capture("screen", cols, [["wait", "SESSION"], ["input", "start it{Enter}"], ["wait", "paused"], ["input", "/bug the panel looks wrong{Enter}"], ["wait", "Write the report file"], ["input", "{ArrowDown}{Enter}"], ["wait", "navigate"]], ["--side-panel"], 200);
    check(shot.wrapped.length === 0, `at ${cols}: rows wrapped by the terminal: ${shot.wrapped.join(", ")}\n${shot.text}`);
    for (const line of shot.text.split("\n")) check([...line].length <= cols, `at ${cols}: a line is wider than the screen: ${line}`);
    for (const part of ["# Problem report of numaru", "· engine ", "assistant: Done. All tests pass", "run     0/2 goals · 2 criteria open", "claims  1 without a check", "ultraworking"])
      check(shot.text.includes(part), `at ${cols}: ${part}\n${shot.text}`);
    // The objective goes on in a second line of its column instead of ending in the middle of a word.
    check(/Make the parser accept trailing commas in(?: every list of the configuration file)?\s*(?:\n|$)/.test(shot.text) && !/Make the parser accept trailing commas i…/.test(shot.text), `at ${cols}: the objective\n${shot.text}`);
  }
}
