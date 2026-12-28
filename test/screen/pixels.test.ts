import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("no implicit capture or inline output", async () => {
  const a = rig();
  await a.tree();
  await a.press();
  expect(a.b.events).not.toContain("capture");
  a.context.ui.confirm = async (title) => !title.startsWith("Share");
  const result = await a.capture();
  expect(result).toContain("unsupported");
  expect(result + JSON.stringify(a.fake.entries)).not.toMatch(/path|iVBOR/);
  expect(a.b.events.filter((x) => x === "capture")).toHaveLength(1);
});
