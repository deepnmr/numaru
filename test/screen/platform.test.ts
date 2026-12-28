import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
import { open } from "../../src/screen/backend.ts";
test("nonlocal, missing and unknown states are separate denials", async () => {
  await expect(
    open(
      "",
      async () => {},
      () => {},
      "aix",
    ),
  ).rejects.toThrow("UnsupportedOS");
  for (const [change, code] of [
    [{ local: false }, "RemoteSession"],
    [{ display: false }, "NoDisplay"],
    [{ lock: "locked" }, "Locked"],
    [{ lock: "unknown" }, "LockUnknown"],
  ] as const) {
    const { b, capture } = rig();
    Object.assign(b.probe, change);
    expect(await capture()).toContain(code);
    expect(b.events).toEqual(["hello", "probe"]);
  }
});
