import { expect, test } from "bun:test";
import { guard } from "../../src/guard/index.ts";
import { createFake } from "../support/fake-api.ts";

test("YOLO is process opt-in and produces a visible warning without disabling guards", async () => {
  const fake = createFake(guard);
  try {
    expect(fake.flags.get("yolo")).toBe(false);
    await fake.fire("session_start", { reason: "startup" });
    expect(fake.status.has("yolo")).toBe(false);
    expect(fake.approvesShell()).toBe(false);
    fake.flags.set("yolo", true);
    expect(fake.approvesShell()).toBe(true);
    await fake.fire("session_start", { reason: "startup" });
    expect(fake.status.get("yolo")).toContain("YOLO");
    expect(fake.notes.at(-1)?.message).toContain("Deny rules");
    const denied = await fake.fire("tool_call", { toolName: "bash", input: { command: "cat ~/.ssh/id_rsa" }, toolCallId: "test" });
    expect(denied.some(result => result?.block)).toBe(true);
    const settings = await fake.fire("tool_call", { toolName: "write", input: { path: fake.api.settings.path(), content: "{}" }, toolCallId: "settings" });
    expect(settings.some(result => result?.block)).toBe(true);
  } finally { fake.dispose(); }
  const next = createFake(guard);
  try { expect(next.flags.get("yolo")).toBe(false); } finally { next.dispose(); }
});
