import { expect, test } from "bun:test";
import { rig } from "./fake.ts";

test("after an input whose effect is not confirmed, the window must be read again before the next input", async () => {
  const a = rig();
  await a.tree();
  a.b.seen = "none";
  expect(await a.press()).toContain("Unconfirmed");
  a.b.seen = "changed";
  expect(await a.press()).toContain("ObserveRequired");
  expect(a.b.commits).toBe(1);
  await a.tree();
  expect(await a.press({ gen: "g2" })).toContain('"observed":"changed"');
  expect(a.b.commits).toBe(2);
});

test("a failed input with a partial or unknown effect closes the window the same way; one with no effect does not", async () => {
  for (const effect of ["partial", "unknown"] as const) {
    const a = rig();
    await a.tree();
    a.b.commitFails = { code: "Refused", reason: "half done", effect, released: true };
    expect(await a.press()).toContain("Refused");
    a.b.commitFails = undefined;
    expect(await a.press()).toContain("ObserveRequired");
    expect(a.b.commits).toBe(1);
  }
  const a = rig();
  await a.tree();
  a.b.commitFails = { code: "Refused", reason: "not sent", effect: "none" };
  expect(await a.press()).toContain("Refused");
  a.b.commitFails = undefined;
  expect(await a.press()).toContain('"observed":"changed"');
});

test("a menu listing is no new reading of the window", async () => {
  const a = rig();
  await a.tree();
  a.b.seen = "none";
  expect(await a.press()).toContain("Unconfirmed");
  await a.call("menus", { win: "w" });
  expect(await a.call("menu", { win: "w", gen: "g1", ref: "r", params: { path: ["Mark"] } })).toContain("ObserveRequired");
});
