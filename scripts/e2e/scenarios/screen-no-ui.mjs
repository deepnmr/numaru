import {
  assert,
  setup,
  printRun,
  results,
  tree,
  press,
  capture,
} from "../../../test/screen/engine.mjs";
export default async (w) => {
  const calls = await setup(w);
  await printRun(w, [
    tree,
    press("Mark", "foreground"),
    press("Delete"),
    capture,
  ]);
  assert.ok(!calls().some((x) => x === "commit" || x === "capture"));
  const res = results(w);
  assert.equal(res.length, 4);
  assert.ok(!res[0].isError);
  for (const r of res.slice(1))
    assert.ok(r.isError && r.text.includes("ConsentRequired"), r.text);
};
