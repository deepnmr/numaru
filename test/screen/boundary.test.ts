import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("absolute exclusions override any answer", async () => {
  for (const name of [
    "Terminal",
    "Run dialog",
    "Security",
    "Permissions",
    "Password",
    "unknown",
  ]) {
    const a = rig();
    if (name === "unknown") a.b.app.key = a.b.item.app = "unverified";
    else a.b.item.name = name + " private-data";
    expect(await a.tree()).not.toContain("private-data");
    expect(await a.press()).toContain("PolicyBlocked");
    expect(a.b.events).not.toContain("tree");
    expect(a.b.commits).toBe(0);
  }
});
