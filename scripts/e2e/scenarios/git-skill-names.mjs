// The git skill by every name: /skill:git, its old name in /skill:git-master and /git-master, and as the skill of a helper.
// Each way brings the procedure and, once, the rule about the last line of a commit.
import { check, equal } from "../lib.mjs";

const count = (text, part) => text.split(part).length - 1;

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  const said = async (message) => {
    const before = world.modelLog().length;
    const run = await world.ask(message);
    equal(run.code, 0, run.stderr);
    const request = world.modelLog().slice(before).find((entry) => entry.kind === "context_with_system")?.event.messages;
    check(request, `the model was asked: ${message}`);
    return JSON.stringify(request);
  };
  world.script([
    { match: "hand it out", times: 1, toolCalls: [{ name: "task", arguments: { tasks: [{ prompt: "commit in a helper", skills: ["git-master"] }] } }] },
    { onTool: "task", text: "handed out" },
    { text: "ok" },
  ]);
  for (const message of ["/skill:git-master commit the work", "/skill:git commit the work", "/git-master commit the work", "/git commit the work"]) {
    const text = await said(message);
    equal([message, count(text, "Look before you act"), count(text, "<numaru-commit-footer>")], [message, 1, 1], "procedure and rule");
    check(text.includes("commit the work"), "the request goes along");
  }
  const before = world.modelLog().length;
  const run = await world.ask("hand it out");
  equal(run.code, 0, run.stderr);
  const result = world.modelLog().slice(before).flatMap((entry) => entry.toolResults ?? []).find((entry) => entry.toolName === "task");
  check(result && !result.isError && !result.text.includes("Unknown skill"), `a helper takes the skill by its old name: ${result?.text}`);
}
