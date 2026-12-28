import {
  setup,
  run,
  results,
  assert,
  tree,
  press,
} from "../../../test/screen/engine.mjs";
export default async (w) => {
  const calls = await setup(w);
  await run(w, [tree, press()]);
  assert.equal(calls().filter((x) => x === "spawn").length, 1);
  assert.ok(calls().includes("commit"));
  assert.ok(calls().includes("EOF"), JSON.stringify(calls()));
  await run(w, [press()]);
  assert.ok(results(w).at(-1).text.includes("StaleRef"));
  assert.equal(calls().filter((x) => x === "EOF").length, 2);
  assert.equal(calls().filter((x) => x === "commit").length, 1);
};
