import {
  assert,
  setup,
  tree,
  press,
  run,
  results,
  entries,
} from "../../../test/screen/engine.mjs";

export default async (w) => {
  await setup(w);
  const secret = "sk-" + "a".repeat(32);
  await run(w, [
    tree,
    press(),
    {
      action: "set",
      args: { win: "w", gen: "g", ref: "Mark", params: { text: secret } },
    },
    press("Partial"),
  ]);
  const records = entries(w).filter((e) => e.action !== "tree");
  const result = results(w);
  assert.equal(records.length, 6, JSON.stringify(records));
  assert.deepEqual(
    records.filter((e) => e.stage === "end").map((e) => e.result),
    ["OK", "PolicyBlocked", "Partial"],
  );
  assert.equal(records.at(-1).effect, "partial");
  assert.equal(new Set(records.map((e) => e.call)).size, 3);
  assert.ok(!JSON.stringify([result, records]).includes(secret));
};
