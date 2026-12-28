import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("concurrent commits have a single lease", async () => {
  const a = rig(),
    b = rig();
  await a.tree();
  await b.tree();
  a.b.hook = async (op) => {
    if (op === "commit") expect(await b.press()).toContain("Busy");
  };
  await a.press();
  expect(a.b.commits).toBe(1);
  expect(b.b.commits).toBe(0);
  await a.rt.dispose();
  expect(await a.press()).toContain("Stopped");
  expect(await rig().press()).toContain("StaleRef");
});
