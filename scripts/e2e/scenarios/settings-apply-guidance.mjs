// The system prompt says how a changed setting comes into force, for the place the session runs in: a run that answers
// once names the next run, a session over RPC never offers a slash command.
import { check } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

export default async function settingsApplyGuidance(world) {
  world.script([{ match: ".", text: "ok" }]);
  const prompt = () => world.modelLog().filter((row) => row.kind === "system").at(-1)?.systemPrompt ?? "";
  const section = () => prompt().slice(prompt().indexOf("## Applying settings"));

  const once = await world.ask("hello");
  check(once.code === 0, once.stderr);
  check(section().includes("answers once and ends") && section().includes("applies to the next run"), section().slice(0, 400));
  check(!section().includes("/reload"), "no slash command for a run without a screen");

  const client = await rpc(world);
  try {
    const from = client.events.length;
    await client.send("prompt", { message: "hello over rpc" });
    await client.wait((event) => event.type === "agent_end", from);
    check(section().includes("over RPC") && section().includes("no slash commands"), section().slice(0, 400));
    check(!section().includes("/reload"), "no slash command over RPC");
  } finally {
    await client.close();
  }
}
