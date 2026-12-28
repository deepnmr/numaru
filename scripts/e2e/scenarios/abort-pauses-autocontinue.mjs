import { equal } from "../lib.mjs";
import { rpc, continues } from "./goal-continues.mjs";

export default async function abortPauses(world) {
  world.script([
    {
      match: "start abort",
      times: 1,
      toolCalls: [
        { name: "goal_set", arguments: { objective: "Abort-safe objective" } },
        { name: "todo", arguments: { op: "append", items: ["Check resume"] } },
      ],
    },
    {
      onTool: "goal_set",
      toolCalls: [{ name: "bash", arguments: { command: "sleep 60" } }],
    },
    { match: "resume work", text: "Continue next." },
    {
      match: "Continue toward",
      toolCalls: [
        { name: "todo", arguments: { op: "done", item: "Check resume" } },
        { name: "goal_update", arguments: { state: "complete" } },
      ],
    },
    { onTool: "todo", text: "Done." },
  ]);
  const client = await rpc(world);
  try {
    const running = client.wait(
      (e) => e.type === "tool_execution_start" && e.toolName === "bash",
    );
    await client.send("prompt", { message: "start abort" });
    await running;
    const settled = client.wait((e) => e.type === "agent_settled");
    await client.send("abort");
    await settled;
    await client.send("get_state");
    equal(continues(world).length, 0, "abort sends no goal continuation");
    const resumed = client.wait(
      (e) => e.type === "tool_execution_end" && e.toolName === "goal_update",
    );
    await client.send("prompt", { message: "resume work" });
    await resumed;
    equal(continues(world).length, 1, "new input restores continuation");
  } finally {
    await client.close();
  }
}
