import { setup, assert, rpc, status } from "../../../test/screen/engine.mjs";
export default async (w) => {
  const calls = await setup(w);
  w.script([
    {
      match: "^parent$",
      toolCalls: [
        { name: "task", arguments: { tasks: [{ prompt: "inspect child" }] } },
      ],
    },
    {
      match: "inspect child",
      toolCalls: [{ name: "screen", arguments: status }],
    },
  ]);
  const r = await rpc(w);
  try {
    await r.turn("parent");
    const requests = w
      .modelLog()
      .filter((x) => x.kind === "request" && x.lastText === "inspect child");
    assert.ok(requests.length);
    for (const x of requests) assert.ok(!x.tools.includes("screen"));
    assert.deepEqual(calls(), []);
  } finally {
    await r.close();
  }
};
