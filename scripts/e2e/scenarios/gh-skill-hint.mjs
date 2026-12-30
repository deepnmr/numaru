// After a shell command with gh the model gets one hidden message that names the command of the github skill, once in a
// session. The result of the command stays as it was.
import { check, equal } from "../lib.mjs";

const hint = /^numaru: for gh (pr view|issue list), the github skill has node \/\S+\/skills\/github\/scripts\/github\.mjs (pr view|issue list) /;

export default async function scenario(world) {
  world.script([
    { match: "^use gh$", toolCalls: [{ name: "bash", arguments: { command: "gh pr view 3 2>&1 || true" } }, { name: "bash", arguments: { command: "env GH_PAGER= gh issue list 2>&1 || true" } }] },
    { match: "^numaru: for gh ", text: "HINTED" },
    { onTool: "^bash$", text: "PLAIN $RESULT" },
  ]);
  world.settings({ kibitzer: { enabled: false } });
  const run = await world.ask("use gh");
  check(run.code === 0, run.stderr);
  equal(run.answer.trim(), "HINTED", "the model was asked again with the hint last");
  const contexts = world.modelLog().filter((row) => row.kind === "context_with_system");
  const { messages } = contexts.at(-1).event;
  const results = messages.filter((message) => message.role === "toolResult");
  equal(results.length, 2, "both commands ran");
  check(!JSON.stringify(results).includes("numaru: for gh"), "the results hold no hint");
  const hints = messages.filter((message) => message.role === "custom" && JSON.stringify(message.content).includes("numaru: for gh"));
  equal(hints.map(({ display }) => display), [false], "one hidden message");
  const text = typeof hints[0].content === "string" ? hints[0].content : hints[0].content[0].text;
  check(hint.test(text), text);
  world.settings({ kibitzer: { enabled: false }, guard: { githubHint: false } });
  const quiet = await world.ask("use gh");
  check(quiet.code === 0, quiet.stderr);
  check(quiet.answer.startsWith("PLAIN "), quiet.answer);
}
