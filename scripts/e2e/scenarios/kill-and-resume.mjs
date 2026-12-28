import { check, equal } from "../lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rpc, continues } from "./goal-continues.mjs";

function cleanGroup(pid) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

export default async function killAndResume(world) {
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(
    join(world.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: { rules: [{ tool: "bash", match: "*", action: "allow" }] },
    }),
  );
  world.script([
    {
      match: "start recover",
      times: 1,
      toolCalls: [
        {
          name: "goal_set",
          arguments: { objective: "Recover durable objective" },
        },
        {
          name: "todo",
          arguments: { op: "append", items: ["Recover durable todo"] },
        },
      ],
    },
    {
      onTool: "goal_set",
      toolCalls: [
        {
          name: "bg_run",
          arguments: { command: "sleep 120", title: "recovery-command" },
        },
      ],
    },
    { onTool: "bg_run", text: "Waiting for background work." },
  ]);
  const client = await rpc(world);
  let pid;
  let oldId;
  let session;
  try {
    const bg = client.wait(
      (e) => e.type === "tool_execution_end" && e.toolName === "bg_run",
    );
    const idle = client.wait((e) => e.type === "agent_settled");
    await client.send("prompt", { message: "start recover" });
    const result = await bg;
    pid = result.result?.details?.pid;
    oldId = result.result?.details?.id;
    check(
      typeof pid === "number",
      `background process started: ${JSON.stringify(result)}`,
    );
    await idle;
    equal(continues(world).length, 0, "pending command prevents continuation");
    session = (await client.send("get_state")).data.sessionId;
    client.child.kill("SIGKILL");
    await client.closed;
    let orphan = false;
    try {
      process.kill(pid, 0);
      orphan = true;
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    check(orphan, "background process survives parent SIGKILL");
    world.script([
      {
        match: "inspect recovery",
        toolCalls: [
          { name: "goal_status", arguments: {} },
          { name: "bg_kill", arguments: { id: oldId } },
        ],
      },
      { onTool: "bg_kill", text: "$RESULT" },
      { onTool: "goal_status", text: "$RESULT" },
      {
        match: "Continue toward",
        toolCalls: [
          {
            name: "todo",
            arguments: { op: "done", item: "Recover durable todo" },
          },
          { name: "goal_update", arguments: { state: "complete" } },
        ],
      },
      { onTool: "todo", text: "Recovery complete." },
    ]);
    const offset = world.modelLog().length;
    const resumed = await world.ask("inspect recovery", {
      args: ["--session", session],
    });
    equal(resumed.code, 0, resumed.stderr);
    const logs = world.modelLog().slice(offset);
    const prompt = logs.find((e) => e.kind === "system")?.systemPrompt ?? "";
    check(
      prompt.includes("Recover durable objective") &&
        prompt.includes("Recover durable todo"),
      "resumed prompt restores goal and todo",
    );
    check(
      prompt.includes(`Process ${pid}`) &&
        prompt.includes(`bg_kill with id ${oldId}`),
      "resumed prompt reports orphan and old kill id",
    );
    let stillAlive = true;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      stillAlive = false;
    }
    check(!stillAlive, "bg_kill with old id ends orphan process");
    pid = undefined;
    const output = logs
      .flatMap((e) => e.toolResults ?? [])
      .map((e) => e.text)
      .join("\n");
    check(
      output.includes("interrupted") && output.includes("recovery-command"),
      "engine lists killed command interrupted",
    );
    equal(continues(world).length, 1, "one resumed continuation");
  } finally {
    if (client.child.exitCode === null && client.child.signalCode === null) {
      client.child.kill("SIGKILL");
      await client.closed;
    }
    if (typeof pid === "number") {
      cleanGroup(pid);
    }
  }
}
