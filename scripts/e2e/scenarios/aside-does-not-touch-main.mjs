import { readFileSync } from "node:fs";
import { check } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";
export default async function scenario(world) {
  world.script([
    {
      match: "^busy main",
      toolCalls: [
        { name: "bash", arguments: { command: "sleep 3; printf main-result" } },
      ],
    },
    { onTool: "bash", text: "main completed normally" },
    { match: "Side question:\\nwhat is 2\\+2", text: "aside-answer-four" },
  ]);
  const client = await rpc(world);
  try {
    const start = client.events.length;
    await client.send("prompt", { message: "busy main" });
    await client.wait((event) => event.type === "tool_execution_start", start);
    const asideStart = client.events.length;
    await client.send("prompt", { message: "/aside what is 2+2" });
    await client.wait(
      (event) => JSON.stringify(event).includes("aside-answer-four"),
      asideStart,
    );
    await client.wait((event) => event.type === "agent_settled", start);
    check(
      JSON.stringify(client.events).includes("main completed normally"),
      "main finishes normally",
    );
    const text = world
      .sessionFiles()
      .map((path) => readFileSync(path, "utf8"))
      .join("\n");
    check(
      !text.includes("what is 2+2") && !text.includes("aside-answer-four"),
      "aside absent from main session",
    );
    const request = world
      .modelLog()
      .find(
        (row) =>
          row.kind === "request" && row.lastText.includes("Side question:"),
      );
    check(
      request?.lastText.includes("busy main"),
      "aside receives recent context",
    );
    check(request.tools.length === 0, "side process has no tools");
  } finally {
    await client.close();
  }
}
