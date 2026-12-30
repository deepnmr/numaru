import { expect, test } from "bun:test";
import { rig } from "./fake.ts";

const said = /may already have been delivered/;
test("an error after which part of the input may have arrived says so to the model", async () => {
  for (const effect of ["partial", "unknown", "none"] as const) {
    const a = rig();
    await a.tree();
    a.b.commitFails = { code: "FocusChanged", reason: "FocusChanged", effect, released: true };
    const reply = await a.press();
    expect(reply).toStartWith("FocusChanged: FocusChanged");
    if (effect === "none") expect(reply).not.toMatch(said);
    else expect(reply).toMatch(said);
  }
});
test("so do an input nobody saw arrive and one whose keys may still be down, but nothing refused before", async () => {
  const a = rig();
  await a.tree();
  a.b.seen = "none";
  expect(await a.press()).toMatch(said);
  const refused = rig();
  expect(await refused.press()).not.toMatch(said);
  const held = rig();
  await held.tree();
  held.b.release = false;
  const reply = await held.press({ route: "foreground" });
  expect(reply).toStartWith("ReleaseUnknown");
  expect(reply).toMatch(said);
  // The next call sent nothing.
  expect(await held.press()).not.toMatch(said);
  held.rt.acknowledgeRelease();
});
