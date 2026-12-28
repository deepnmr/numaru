import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("unobserved delivery never escalates, retries or captures", async () => {
  const a = rig();
  await a.tree();
  a.b.seen = "none";
  expect(await a.press()).toContain("Unconfirmed");
  expect(a.b.elapsed).toBe(500);
  expect(a.b.commits).toBe(1);
  expect(a.b.intent?.route).toBe("background");
  expect(a.b.events).not.toContain("capture");
});
