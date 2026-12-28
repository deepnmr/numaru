import { expect, test } from "bun:test";
import { point, rig, node } from "./fake.ts";
import { join } from "node:path";
import { symlinkSync, existsSync } from "node:fs";
import { screen } from "../../src/screen/index.ts";
import { createFake } from "../support/fake-api.ts";

test("consequences distinguish ordinary entry, replacement, line breaks and approval labels", async () => {
  for (const [value, text, expected] of [
    ["", "hello", 0],
    ["x", "x", 0],
    ["old", "new", 1],
    ["", "a\nb", 1],
    ["", "a\tb", 1],
    ["", "a\u2028b", 1],
  ] as const) {
    const a = rig();
    a.b.nodes = [{ ...node, value }];
    await a.tree();
    a.fake.answers.confirm = false;
    await a.call("set", { win: "w", gen: "g1", ref: "r", params: { text } });
    expect(a.checks.length).toBe(expected);
    expect(a.b.commits).toBe(1 - expected);
  }
  for (const name of [
    "Yes",
    "Confirm",
    "OK",
    "Install",
    "승인",
    "Share",
    "🗑",
    "Mark",
  ]) {
    const a = rig();
    a.b.name = name;
    await a.tree();
    await a.capture();
    a.checks.length = 0;
    await a.call("click", {
      win: "w",
      gen: "g1",
      ref: "r",
      route: "foreground",
      params: { point },
    });
    expect(a.checks.length).toBe(name === "Mark" ? 1 : 2);
  }
});
test("drag stays inside one approved element at both ends before and after confirmation", async () => {
  for (const when of [1, 2, 3, 4, 5]) {
    const a = rig();
    await a.tree();
    await a.capture();
    let hits = 0;
    a.b.hook = async (op) => {
      if (op === "locate" && ++hits === when) a.b.hit = "other";
    };
    await a.call("drag", {
      win: "w",
      gen: "g1",
      ref: "r",
      route: "foreground",
      params: { from: point, to: point },
    });
    expect(a.b.commits).toBe(when === 5 ? 1 : 0);
  }
});
test("typing rechecks after a dialog and shows quoted parameters", async () => {
  const a = rig();
  await a.tree();
  let message = "";
  a.context.ui.confirm = async (_, m) => {
    message = m;
    a.b.name = "Changed";
    return true;
  };
  await a.call("type", {
    win: "w",
    gen: "g1",
    ref: "r",
    route: "foreground",
    params: { text: "example" },
  });
  expect(message).toContain("example");
  expect(a.b.commits).toBe(0);
});
test("capture rejects changed selection and bounds file retention", async () => {
  const a = rig();
  a.context.ui.confirm = async () => {
    a.b.item.name = "Other";
    return true;
  };
  expect(await a.capture()).toContain("StaleRef");
  expect(a.b.events).not.toContain("capture");
  const b = rig();
  const first = JSON.parse(await b.capture()) as { path: string };
  for (let i = 0; i < 5; i++) await b.capture();
  expect(existsSync(first.path)).toBe(false);
});
test("a dangling alias of a future consent file is blocked", async () => {
  const f = createFake();
  try {
    f.setSettings("screen", { enabled: true });
    screen.setup(f.api, f.shared);
    const alias = join(f.home, "alias");
    symlinkSync(join(f.shared.configRoot(), "screen/app-consent.json"), alias);
    expect(
      await f.fire("tool_call", {
        toolName: "write",
        toolCallId: "id",
        input: { path: alias },
      }),
    ).toContainEqual({
      block: true,
      reason: "Screen access can only be granted by the user.",
    });
  } finally {
    f.dispose();
  }
});

test("loss of focus with an unchanged label prevents key delivery", async () => {
  const a = rig();
  await a.tree();
  a.context.ui.confirm = async () => {
    a.b.focused = false;
    return true;
  };
  const reply = await a.call("type", {
    win: "w",
    gen: "g1",
    ref: "r",
    route: "foreground",
    params: { text: "entry" },
  });
  expect(reply).toContain("FocusChanged");
  expect(a.b.commits).toBe(0);
});
test("a concurrent stop waits for failed close rather than assuming release", async () => {
  const a = rig();
  await a.tree();
  const closing = Promise.withResolvers<void>();
  a.b.close = () => closing.promise;
  const teardown = a.call("close");
  const stop = a.rt.stop("user");
  closing.reject(Error("ReleaseUnknown"));
  expect(await stop).toBe(false);
  expect(await teardown).toContain("ReleaseUnknown");
});
