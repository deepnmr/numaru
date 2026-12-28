import { check, equal } from "../lib.mjs";
import { rpc } from "../layers/level2/rpc.mjs";

export default async function scenario(world) {
  world.script([
    {
      match: "^look$",
      toolCalls: [
        { name: "tool_search", arguments: { query: "session_open session_list", limit: 20 } },
      ],
    },
    {
      match: "^child-work$",
      toolCalls: [
        { name: "session_done", arguments: { result: "opened-result-marker" } },
      ],
      times: 1,
    },
    {
      match: "^parent-work$",
      toolCalls: [
        {
          name: "session_open",
          arguments: {
            name: "worker",
            prompt: "child-work",
            model: { provider: "script", id: "main" },
          },
        },
      ],
      times: 1,
    },
    {
      match: "^list-workers$",
      toolCalls: [{ name: "session_list", arguments: {} }],
      times: 1,
    },
  ]);
  const client = await rpc(world);
  try {
    await client.turn("look");
    const notified = client.wait(
      (event) =>
        event.type === "message_end" &&
        JSON.stringify(event.message).includes("opened-result-marker") &&
        event.message?.role === "assistant",
    );
    await client.turn("parent-work");
    await notified;
    // get_state is an event barrier; list also syncs the engine registry.
    const state = await client.send("get_state");
    if (state.isStreaming)
      await client.wait((event) => event.type === "agent_settled");
    await client.turn("list-workers");
    const results = client.events.filter(
      (event) =>
        event.type === "entry_appended" &&
        JSON.stringify(event).includes("numaru:session-notified"),
    );
    equal(results.length, 1, "parent receives one completion");
    const list = client.events.find(
      (event) =>
        event.type === "tool_execution_end" &&
        event.toolName === "session_list",
    );
    check(
      JSON.stringify(list).includes("done-claimed"),
      "list shows claimed completion",
    );
    check(
      world
        .modelLog()
        .some(
          (record) =>
            record.kind === "request" &&
            record.lastText.includes("opened-result-marker"),
        ),
      "parent model sees result marker",
    );
  } finally {
    await client.close();
  }
}
