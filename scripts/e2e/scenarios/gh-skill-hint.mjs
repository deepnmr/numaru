// A shell command with gh gets one line that names the command of the github skill, once in a session.
import { check } from "../lib.mjs";

export default async function scenario(world) {
  world.script([
    { match: "^use gh$", toolCalls: [{ name: "bash", arguments: { command: "gh pr view 3 2>&1 || true" } }, { name: "bash", arguments: { command: "env GH_PAGER= gh issue list 2>&1 || true" } }] },
    { onTool: "^bash$", text: "$RESULT" },
  ]);
  world.settings({ kibitzer: { enabled: false } });
  const run = await world.ask("use gh");
  check(run.code === 0, run.stderr);
  const lines = run.answer.split("\n").filter((line) => line.startsWith("numaru: for gh "));
  check(lines.length === 1, run.answer);
  check(/^numaru: for gh (pr view|issue list), the github skill has node \/\S+\/skills\/github\/scripts\/github\.mjs (pr view|issue list) /.test(lines[0]), lines[0]);
  world.settings({ kibitzer: { enabled: false }, guard: { githubHint: false } });
  const quiet = await world.ask("use gh");
  check(quiet.code === 0, quiet.stderr);
  check(!quiet.answer.includes("numaru: for gh"), quiet.answer);
}
