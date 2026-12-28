import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("references expire across reads, sessions, windows and process incarnations", async () => {
  const a = rig();
  await a.tree();
  await a.tree();
  expect(await a.press()).toContain("StaleRef");
  const other = rig();
  expect(await other.press()).toContain("StaleRef");
  a.b.item.key = "other";
  expect(await a.press({ win: "other", gen: "g2" })).toContain("StaleRef");
  a.b.item.key = "w";
  a.b.item.app = a.b.app.key = "mac:team:new";
  expect(await a.press({ gen: "g2" })).toContain("StaleRef");
  expect(a.b.commits + other.b.commits).toBe(0);
});
