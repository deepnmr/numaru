import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
test("bounded waits read one tree at a time, respect partial trees and abort", async () => {
  for (const mode of ["found", "partial", "abort"]) {
    const a = rig();
    const c = new AbortController();
    a.context.signal = c.signal;
    a.b.truncated = true;
    a.b.hook = async (op) => {
      if (op === "tree") {
        if (mode === "abort") c.abort();
        if (mode === "found" && a.b.count === 2)
          a.b.nodes[0] = { ...a.b.nodes[0]!, name: "Done" };
      }
    };
    const result = await a.call("wait", {
      win: "w",
      state: mode === "partial" ? "absent" : "present",
      role: "button",
      name: "Done",
      timeoutMs: 10000,
    });
    if (mode === "found") {
      expect(a.b.count).toBe(3);
      expect(result).toContain("g3");
    } else if (mode === "partial") {
      expect(result).toContain("Timeout");
      expect(a.clock.time).toBe(10000);
    } else expect(a.rt.stopped).toBe(true);
    expect(a.b.events).not.toContain("capture");
  }
});
