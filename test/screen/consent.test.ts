import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("foreground and effect require distinct fresh grants", async () => {
  for (const mode of ["normal", "time", "target", "headless"]) {
    const a = rig();
    a.b.name = "Delete";
    await a.tree();
    if (mode === "headless") a.fake.hasUI = false;
    const confirm = a.context.ui.confirm;
    a.context.ui.confirm = async (t, m) => {
      if (mode === "time") a.clock.time += 30000;
      if (mode === "target") a.b.item.name = "Different";
      return confirm(t, m);
    };
    await a.press({ route: "foreground" });
    expect(a.b.commits).toBe(mode === "normal" ? 1 : 0);
    if (mode === "normal") {
      expect(a.checks).toEqual([
        "Bring forward once?",
        "Confirm this action once?",
      ]);
      a.fake.answers.confirm = false;
      await a.press({ route: "foreground" });
      expect(a.b.commits).toBe(1);
    }
  }
});
test("process app consent preserves action confirmation and secret boundaries", async () => {
  const a = rig();
  a.fake.answers.select = () => "allow until nmr exits";
  await a.tree();
  a.b.name = "Delete";
  a.fake.answers.confirm = false;
  expect(await a.press()).toContain("ConsentRequired");
  expect(a.checks).toEqual(["Confirm this action once?"]);
  expect(a.b.commits).toBe(0);
  a.fake.answers.confirm = true;
  const secret = "ghp_" + "B".repeat(36);
  expect(
    await a.call("type", {
      win: "w",
      gen: "g1",
      ref: "r",
      route: "foreground",
      params: { text: secret },
    }),
  ).toContain("PolicyBlocked");
  expect(a.b.commits).toBe(0);
  a.b.name = "Mark";
  await a.press();
  expect(a.b.commits).toBe(1);
});
