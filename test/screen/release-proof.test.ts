import { expect, test } from "bun:test";
import { rig } from "./fake.ts";

test("a missing release proof at commit prevents every later input in that session", async () => {
  const { b, tree, press, call, rt } = rig();
  await tree();
  b.hook = async (op) => {
    if (op === "commit") b.release = false;
  };
  expect(await press({ route: "foreground" })).toContain("ReleaseUnknown");
  expect(b.commits).toBe(1);
  expect(b.blocked).toBe(true);
  expect(rt.stopped).toBe(true);
  const sent = [...b.events];
  // Even if the backend would now report success, the caller cannot clear the latch.
  b.hook = undefined;
  b.release = true;
  expect(await press()).toContain("Stopped");
  expect(
    await call("type", {
      win: "w",
      gen: "g1",
      ref: "r",
      route: "foreground",
      params: { text: "second" },
    }),
  ).toContain("Stopped");
  expect(await press({ route: "foreground" })).toContain("Stopped");
  expect(b.events).toEqual(sent);
  expect(b.commits).toBe(1);
  const next = rig();
  await next.tree();
  expect(await next.press()).toContain("ReleaseUnknown");
  rt.acknowledgeRelease();
  await next.press();
  expect(next.b.commits).toBe(1);
});
