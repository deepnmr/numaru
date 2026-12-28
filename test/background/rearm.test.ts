import { expect, test } from "bun:test";
import type { GuardService } from "../../src/services.ts";
import { setup } from "./support.ts";

test("resume rearms live commands once and checks permission again", async () => {
  const fake = setup();
  fake.hasUI = true;
  fake.answers.confirm = true;
  try {
    await fake.call("monitor", {
      op: "command",
      command: "cat",
      pattern: "READY",
    });
    await fake.fire("session_start", { reason: "resume" });
    expect(fake.watches).toHaveLength(2);
    await fake.fire("session_start", { reason: "resume" });
    expect(fake.watches).toHaveLength(3);
    const guard = fake.shared.service<GuardService>("guard");
    guard.shellVerdict = () => ({ action: "deny", reason: "changed" });
    await fake.fire("session_start", { reason: "resume" });
    expect(fake.watches).toHaveLength(3);
    expect(fake.notes.at(-1)!.message).toContain("changed");
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("stopped monitors are not rearmed", async () => {
  const fake = setup();
  try {
    const result = await fake.call("monitor", {
      op: "command",
      command: "cat",
      pattern: "READY",
    });
    await fake.call("monitor", {
      op: "stop",
      id: (result.details as { id: string }).id,
    });
    await fake.fire("session_start", { reason: "resume" });
    expect(fake.watches).toHaveLength(1);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("startup also restores entries from a reopened session", async () => {
  const fake = setup();
  fake.hasUI = true;
  fake.answers.confirm = true;
  try {
    await fake.call("monitor", {
      op: "command",
      command: "cat",
      pattern: "READY",
    });
    await fake.fire("session_start", { reason: "startup" });
    expect(fake.watches).toHaveLength(2);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
