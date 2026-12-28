import { expect, test } from "bun:test";
import { point, rig } from "./fake.ts";
test("invalidated frames never produce input", async () => {
  for (const change of [
    "new",
    "move",
    "resize",
    "scale",
    "time",
    "gap",
    "window",
  ]) {
    const a = rig();
    await a.tree();
    await a.capture();
    const w = a.b.item;
    if (change === "new") {
      a.b.frame = { ...a.b.frame, frame: "other" };
      await a.capture();
    }
    if (change === "move") w.bounds.x++;
    if (change === "resize") w.bounds.w++;
    if (change === "scale") w.scale++;
    if (change === "time") a.clock.time = 10000;
    if (change === "window") w.key = "other";
    const result = await a.call("click", {
      route: "foreground",
      win: w.key,
      ref: "r",
      gen: "g1",
      params: { point: { ...point, x: change === "gap" ? 2 : 0 } },
    });
    expect(result).toContain("Stale");
    expect(a.b.commits).toBe(0);
  }
});
