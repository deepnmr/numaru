// Two procedures of an installed copy as the model gets them: the audit of a measurement is offered by itself and comes with
// its command, and the first conversation lets the person choose before anything is remembered.
import { check, equal } from "../lib.mjs";

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  world.script([{ text: "ok" }]);
  const said = async (message) => {
    const before = world.modelLog().length;
    const run = await world.ask(message);
    equal(run.code, 0, run.stderr);
    const rows = world.modelLog().slice(before);
    return { request: JSON.stringify(rows.find((entry) => entry.kind === "context_with_system")?.event.messages ?? ""), prompt: rows.find((entry) => entry.kind === "system")?.systemPrompt ?? "" };
  };
  const audit = await said("/eval-integrity the 88% in README.md");
  check(/<name>eval-integrity<\/name>\s*<description>[^<]*can be trusted/.test(audit.prompt), "the model is offered the audit");
  for (const part of ["**Verdict: INCONCLUSIVE**", "You only read.", "the 88% in README.md"]) check(audit.request.includes(part), `the command brings: ${part}`);
  const first = await said("/onboarding");
  for (const part of ["Nothing goes into memory before they chose it", "numbered list", "without further words"]) check(first.request.includes(part), `the first conversation says: ${part}`);
}
