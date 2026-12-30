import { expect, test } from "bun:test";
import { rig } from "./fake.ts";

function watched() {
  const a = rig();
  const told: string[] = [];
  a.context.ui.notify = (message: string, level?: string) => {
    told.push(level + ": " + message);
  };
  return { ...a, told };
}
test("the user hears once that keys may still be down, whatever the model tries next", async () => {
  const a = watched();
  await a.tree();
  a.b.release = false;
  expect(await a.press({ route: "foreground" })).toContain("ReleaseUnknown");
  expect(a.told).toHaveLength(1);
  expect(a.told[0]).toMatch(/^error: .*keys and buttons/);
  await a.press();
  await a.tree();
  expect(a.told).toHaveLength(1);
  a.rt.acknowledgeRelease();
});
test("the user hears once that the app in front did not come back, also when another error says so", async () => {
  for (const error of [
    { code: "RestoreFailed", reason: "RestoreFailed" },
    { code: "StaleFrame", reason: "StaleFrame (RestoreFailed: it did not come back)" },
  ]) {
    const a = watched();
    a.b.commitFails = { ...error, effect: "partial", released: true };
    for (let round = 0; round < 2; round++) {
      await a.tree();
      expect(await a.press({ gen: "g" + a.b.count, route: "foreground" })).toContain("RestoreFailed");
    }
    expect(a.b.commits).toBe(2);
    expect(a.told).toHaveLength(1);
    expect(a.told[0]).toMatch(/^error: .*in front/);
  }
});
test("other failures and names on the screen say nothing to the user", async () => {
  const a = watched();
  await a.tree();
  a.b.commitFails = { code: "Unconfirmed", reason: "Unconfirmed", effect: "unknown", released: true };
  await a.press();
  await a.call("open", { name: "RestoreFailed" });
  expect(a.told).toEqual([]);
});
