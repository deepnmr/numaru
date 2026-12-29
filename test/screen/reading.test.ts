import { expect, test } from "bun:test";
import { diff, matching } from "../../src/screen/reading.ts";
import type { NodeInfo } from "../../src/screen/wire.ts";
import { node, rig } from "./fake.ts";

const at = (ref: string, name: string, parent?: string): NodeInfo => ({ ref, name, role: "button", states: [], actions: ["AXPress"], ...(parent ? { parent } : {}) });
const page = [at("w", "Window"), at("t", "Toolbar", "w"), at("s", "Save", "t"), at("l", "List", "w"), at("a", "Alpha", "l"), at("b", "Beta", "l")];

test("query keeps what matches and every ancestor of it, in tree order", () => {
  expect(matching(page, "BETA").map((n) => n.ref)).toEqual(["w", "l", "b"]);
  expect(matching(page, "nothing")).toEqual([]);
});

test("a diff names what changed with its place and loses nothing; otherwise the whole tree and why", () => {
  const now = [page[0]!, page[1]!, { ...page[2]!, name: "Saved" }, page[3]!, page[4]!, at("c", "Gamma", "l")];
  expect(diff(page, now)).toEqual({ diff: { added: [{ ...now[2]!, index: 2 }, { ...now[5]!, index: 5 }], removed: ["b"] } });
  expect(diff(page, page.map((n) => ({ ...n, ref: n.ref + "2", ...(n.parent ? { parent: n.parent + "2" } : {}) })))).toEqual({ fallback: "references_not_kept" });
  expect(diff(page, [page[0]!, page[3]!, page[1]!, page[2]!, page[4]!, page[5]!])).toEqual({ fallback: "order_changed" });
  expect(diff(page.slice(0, 2), [{ ...page[0]!, name: "Pane" }, { ...page[1]!, name: "Tools" }])).toEqual({ fallback: "not_shorter" });
});

test("tree takes query or since; since an unknown reading gives the whole tree", async () => {
  const a = rig();
  a.b.nodes = page;
  expect(JSON.parse(await a.call("tree", { win: "w", query: "alpha" })).nodes.map((n: NodeInfo) => n.ref)).toEqual(["w", "l", "a"]);
  a.b.nodes = [...page.slice(0, 5), { ...page[5]!, name: "Better" }];
  const changed = JSON.parse(await a.call("tree", { win: "w", since: "g1" }));
  expect(changed).toMatchObject({ gen: "g2", since: "g1", diff: { added: [{ ref: "b", name: "Better", index: 5 }], removed: [] } });
  expect(changed.nodes).toBeUndefined();
  expect(JSON.parse(await a.call("tree", { win: "w", since: "g0" }))).toMatchObject({ gen: "g3", diffFallback: "unknown_generation", nodes: expect.any(Array) });
  expect(await a.call("tree", { win: "w", since: "g3", query: "x" })).toContain("InvalidArguments");
  expect(await a.press({ gen: "g3", ref: "b" })).toContain('"observed":"changed"');
});

test("wait for quiet reads the window until it stays the same, at most 120 seconds", async () => {
  const a = rig();
  let reads = 0;
  a.b.hook = async (op) => {
    if (op === "tree" && ++reads < 6) a.b.nodes = [{ ...node, name: `Loading ${reads}` }];
  };
  const quiet = JSON.parse(await a.call("wait", { win: "w", state: "quiet", quietMs: 400, timeoutMs: 120000 }));
  expect(quiet).toMatchObject({ state: "quiet", gen: `g${reads}` });
  expect(quiet.waitedMs).toBeGreaterThanOrEqual(400);
  a.b.hook = async (op) => {
    if (op === "tree") a.b.nodes = [{ ...node, name: `Ticking ${++reads}` }];
  };
  const started = a.clock.time;
  expect(await a.call("wait", { win: "w", state: "quiet", timeoutMs: 120000 })).toContain("Timeout");
  expect(a.clock.time - started).toBeGreaterThanOrEqual(120000);
  expect(await a.call("wait", { win: "w", state: "present", timeoutMs: 120000 })).toContain("needs name and role");
});

test("Return in an address field gives the page up to 2 seconds and hands back the new reading", async () => {
  const a = rig();
  a.b.nodes = [{ ...node, role: "AXTextField", name: "Address" }];
  await a.tree();
  let reads = 0;
  a.b.hook = async (op) => {
    if (op === "tree" && ++reads < 4) a.b.nodes = [{ ...node, role: "AXTextField", name: "Address" }, { ...node, ref: "p", name: `Page ${reads}` }];
  };
  const out = JSON.parse(await a.call("chord", { win: "w", gen: "g1", ref: "r", route: "foreground", params: { keys: ["enter"] } }));
  expect(out).toMatchObject({ observed: "changed", settled: true, gen: `g${1 + reads}` });
  expect(reads).toBeGreaterThan(3);
});
