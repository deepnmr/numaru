import { check, equal } from "../lib.mjs";
import { rpc } from "../layers/level2/rpc.mjs";

export default async function scenario(world) {
  // The background jobs ask the same scripted model; this scenario counts the requests of the session alone.
  world.settings({ memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
  const client = await rpc(world);
  try {
    for (let turn = 1; turn <= 60; turn++)
      await client.turn(`steady-turn-${turn}`);
    const answers = client.events.filter(
      (event) =>
        event.type === "message_end" && event.message?.role === "assistant",
    );
    equal(answers.length, 60, "60 answers in one process");
    equal(
      client.events.filter(
        (event) =>
          event.type === "error" ||
          event.type === "extension_error" ||
          event.type === "layer_diagnostic" ||
          event.message?.stopReason === "error",
      ).length,
      0,
      "no errors",
    );
    const systems = world.modelLog().filter((entry) => entry.kind === "system");
    equal(systems.length, 60, "system prompt seen each turn");
    const appended = (entry) =>
      entry.systemPrompt.slice(entry.systemPrompt.indexOf("# numaru"));
    check(systems[0].systemPrompt.includes("# numaru"), "numaru prompt exists");
    equal(
      appended(systems[0]).length,
      appended(systems[59]).length,
      "numaru appended prompt stays constant",
    );
  } finally {
    await client.close();
  }
}
