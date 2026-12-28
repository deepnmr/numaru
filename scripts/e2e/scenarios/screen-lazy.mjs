import { setup, assert, rpc } from "../../../test/screen/engine.mjs";
export default async (w) => {
  const calls = await setup(w, { enabled: false });
  const prompts = [];
  for (const enabled of [false, true]) {
    w.settings({ screen: { enabled } });
    const r = await rpc(w);
    try {
      await r.turn("hello");
      assert.equal(
        w.offeredTools().filter((t) => t === "screen").length,
        Number(enabled),
      );
      const prompt = w
        .modelLog()
        .filter((x) => x.kind === "system")
        .at(-1).systemPrompt;
      prompts.push(prompt);
      assert.deepEqual(calls(), []);
    } finally {
      await r.close();
    }
  }
  assert.equal(prompts[0], prompts[1]);
};
