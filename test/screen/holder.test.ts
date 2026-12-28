import { expect, test } from "bun:test";
import { rig } from "./fake.ts";

test("the refusal names the holder and the setting that the probe reports at run time", async () => {
  for (const holder of ["Terminal", "screen-macos-arm64", "Some Host App"]) {
    const a = rig();
    a.b.probe.holder = holder;
    a.b.probe.rights = [
      { name: "accessibility", state: "denied", setting: "Accessibility" },
      { name: "recording", state: "denied", setting: "Screen Recording" },
    ];
    const tree = await a.call("tree", { win: "w" });
    expect(tree).toContain("PermissionDenied");
    expect(tree).toContain(
      "Enable Accessibility for " + holder + " in System Settings",
    );
    expect(tree).toContain("then restart " + holder + ".");
    expect(tree).not.toContain("Screen Recording");
    const capture = await a.capture();
    expect(capture).toContain(
      "Enable Screen Recording for " + holder + " in System Settings",
    );
    expect(capture).not.toContain("Enable Accessibility");
    if (holder !== "screen-macos-arm64")
      expect(tree + capture).not.toContain("screen-macos-arm64");
    expect(a.b.events).toEqual(["hello", "probe", "probe"]);
  }
});

test("an unknown holder stops instead of guessing a name", async () => {
  const a = rig();
  a.b.probe.holder = "unknown";
  a.b.probe.rights = [
    { name: "accessibility", state: "denied", setting: "Accessibility" },
  ];
  expect(await a.call("tree", { win: "w" })).toContain("HolderUnknown");
});
