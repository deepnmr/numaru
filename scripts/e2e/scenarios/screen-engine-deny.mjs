import {
  assert,
  setup,
  run,
  results,
  tree,
  press,
} from "../../../test/screen/engine.mjs";
export default async (w) => {
  const calls = await setup(w, {
    rules: [{ tool: "screen", action: "deny", match: "*" }],
  });
  await run(w, [tree, press()]);
  const r = results(w);
  assert.equal(r.length, 2);
  for (const response of r)
    assert.ok(
      response.isError && /deny|denied/i.test(response.text),
      response.text,
    );
  assert.deepEqual(calls(), []);
};
