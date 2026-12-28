// A model profile gives a new session without a screen its model; a model on the command line and an older conversation win.
import { check, equal, lastAnswer, parseEvents, scriptLayer } from "../lib.mjs";

export default async function scenario(world) {
  const flags = ["--layer", scriptLayer, "--trust-layer", "--print", "--mode", "json"];
  const ask = async (...args) => {
    const run = await world.nmr([...flags, ...args]);
    equal(run.code, 0, `exit: ${run.stderr.slice(-300)}`);
    return { answer: lastAnswer(parseEvents(run.stdout)), stdout: run.stdout };
  };
  world.settings({ profile: { active: "office", profiles: { office: { models: ["nowhere/model", "script/second:high"] } } } });
  const first = await ask("hello");
  equal(first.answer, "second echo: hello", "the first connected model of the profile");
  check(first.stdout.includes('"model_profile"') && first.stdout.includes("nowhere/model"), "the choice is reported");
  equal((await world.ask("hello")).answer, "main echo: hello", "the command line wins");

  world.settings({ profile: { active: "" } });
  check(!(await ask("hello")).stdout.includes('"model_profile"'), "an empty setting leaves the model alone");
  world.settings({});
  check((await ask("hello")).stdout.includes('"model_profile"'), "without a setting the built-in profiles are tried");

  world.settings({ profile: { active: "script/third" } });
  equal((await ask("hello")).answer, "third echo: hello", "one certain model");
  world.settings({ profile: { active: "office", profiles: { office: { models: ["script/main"] } } } });
  equal((await ask("--continue", "again")).answer, "third echo: again", "a conversation that goes on keeps its model");
}
