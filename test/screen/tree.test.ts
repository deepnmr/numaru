import { expect, test } from "bun:test";
import { rig, node } from "./fake.ts";
import type { Output } from "../../src/screen/wire.ts";
test("tree links, confidential controls and limit", async () => {
  const { b, tree } = rig();
  b.nodes = [
    { ...node, ref: "root", role: "window" },
    { ...node, parent: "root" },
    { ...node, role: "AXSecureTextField", value: "never" },
    ...Array.from({ length: 499 }, (_, i) => ({
      ...node,
      role: "text",
      ref: String(i),
    })),
  ];
  const result = await tree();
  expect(result).not.toContain("never");
  const t = JSON.parse(result) as Output["tree"];
  expect(t.nodes.filter((n) => n.role === "button")).toEqual(
    t.nodes.filter((n) => n.parent === t.nodes[0]?.ref),
  );
  expect(t.nodes.filter((n) => n.parent)).toHaveLength(1);
  expect(t.nodes).toHaveLength(500);
  expect(t.truncated).toBe(true);
});
