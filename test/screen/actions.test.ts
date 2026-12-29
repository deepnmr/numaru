import { expect, test } from "bun:test";
import { createFake } from "../support/fake-api.ts";
import { screen } from "../../src/screen/index.ts";
import { app, node, point, rig } from "./fake.ts";

const other = { key: "mac:apple:example.other", name: "Notes" };

test("open finds an app by its exact name or key, opens it in the background after a question, and names candidates", async () => {
  const a = rig();
  a.b.features = ["launch"];
  a.b.windows = [];
  a.b.apps = [];
  a.b.installed = [{ ...app }, { key: "mac:apple:example.notes2", name: "Notes 2" }];
  a.b.hook = async (op) => {
    if (op === "list" && a.b.launched.length) [a.b.apps, a.b.windows] = [[{ ...app }], [{ ...a.b.item }]];
  };
  const opened = JSON.parse(await a.call("open", { name: "NOTES" }));
  expect(opened).toMatchObject({ app, launched: true, windows: [{ key: "w" }] });
  expect(a.b.launched).toEqual([app.key]);
  expect(a.checks).toContain("Open this app in the background once?");
  a.b.hook = undefined;
  expect(JSON.parse(await a.call("open", { name: app.key }))).toMatchObject({ launched: false, windows: [{ key: "w" }] });
  expect(a.b.launched).toHaveLength(1);
  a.b.apps = [{ ...app }, other];
  const ambiguous = await a.call("open", { name: "notes" });
  expect(ambiguous).toContain("Ambiguous");
  expect(ambiguous).toContain(other.key);
  a.b.apps = [];
  a.b.windows = [];
  a.b.installed = [];
  expect(await a.call("open", { name: "Nothing" })).toContain("NotFound");
});

test("open refuses where the helper cannot open apps, and when the person says no", async () => {
  const a = rig();
  a.b.windows = [];
  a.b.installed = [{ ...app }];
  expect(await a.call("open", { name: "Notes" })).toContain("LaunchUnsupported");
  const b = rig();
  b.b.features = ["launch"];
  b.b.windows = [];
  b.b.apps = [];
  b.b.installed = [{ ...app }];
  b.context.ui.confirm = async (title) => !title.startsWith("Open");
  expect(await b.call("open", { name: "Notes" })).toContain("ConsentRequired");
  expect(b.b.launched).toEqual([]);
});

test("a named action must be one the element offers; one that does more than press is confirmed first", async () => {
  const a = rig();
  a.b.nodes = [{ ...node, actions: ["AXPress", "AXShowMenu", "AXDelete"] }];
  await a.tree();
  expect(await a.call("action", { win: "w", gen: "g1", ref: "r", params: { name: "AXShowMenu" } })).toContain("Unsupported: this helper");
  const b = rig();
  b.b.features = ["named-action"];
  b.b.nodes = [{ ...node, actions: ["AXPress", "AXShowMenu", "AXDelete"] }];
  await b.tree();
  expect(await b.call("action", { win: "w", gen: "g1", ref: "r", params: { name: "AXZoom" } })).toContain('offers ["AXPress","AXShowMenu","AXDelete"]');
  expect(b.b.commits).toBe(0);
  expect(await b.call("action", { win: "w", gen: "g1", ref: "r", params: { name: "AXShowMenu" } })).toContain('"observed":"changed"');
  expect(b.checks.filter((title) => title.startsWith("Confirm"))).toHaveLength(0);
  expect(b.b.intent).toMatchObject({ action: "action", route: "background", params: { name: "AXShowMenu" } });
  await b.tree();
  expect(await b.call("action", { win: "w", gen: "g2", ref: "r", params: { name: "AXDelete" } })).toContain('"observed":"changed"');
  expect(b.checks.filter((title) => title.startsWith("Confirm"))).toHaveLength(1);
});

test("a double click or another button needs a helper that can, and stays a foreground input", async () => {
  const click = async (features: string[], params: Record<string, unknown>, route = "foreground") => {
    const a = rig();
    a.b.features = features;
    await a.tree();
    await a.capture();
    return a.call("click", { win: "w", gen: "g1", ref: "r", route, params: { point, ...params } });
  };
  expect(await click([], { count: 2 })).toContain("clicks once with the left button only");
  expect(await click([], { button: "right" })).toContain("clicks once with the left button only");
  expect(await click(["click-buttons"], { count: 2, button: "right" })).toContain('"observed":"changed"');
  expect(await click(["click-buttons"], { count: 2 }, "background")).toContain("BackgroundUnavailable");
  expect(await click([], { count: 3 })).toContain("Invalid screen arguments");
});

test("with intervention pause a background input waits while the person works in the app", async () => {
  const blind = rig();
  blind.fake.setSettings("screen", { intervention: "pause" });
  await blind.tree();
  expect(await blind.press()).toContain("InterventionUnavailable");
  const a = rig();
  a.fake.setSettings("screen", { intervention: "pause" });
  a.b.features = ["in-use"];
  await a.tree();
  a.b.busy = 4;
  const started = a.clock.time;
  expect(await a.press()).toContain('"observed":"changed"');
  expect(a.clock.time - started).toBeGreaterThanOrEqual(2000);
  await a.tree();
  a.b.busy = 1000;
  expect(await a.press({ gen: "g2" })).toContain("UserActive");
  expect(a.b.commits).toBe(1);
  a.fake.setSettings("screen", { intervention: "continue" });
  a.b.busy = 1000;
  expect(await a.press({ gen: "g2" })).toContain('"observed":"changed"');
});

test("on a system without screen control the command says so", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "aix" });
  const a = createFake();
  try {
    a.setSettings("screen", { enabled: true });
    screen.setup(a.api, a.shared);
    expect(a.tools.size).toBe(0);
    await a.run("screen");
    expect(a.notes.at(-1)!.message).toEndWith("(unsupported_host)");
  } finally {
    Object.defineProperty(process, "platform", platform);
    a.dispose();
  }
});
