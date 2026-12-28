import { expect, test } from "bun:test";
import { setup } from "./support.ts";
import type { GuardService, WaitingService } from "../../src/services.ts";

test("command and file monitors use engine watch APIs", async () => {
  const fake = setup();
  try {
    await fake.call("monitor", {
      op: "command",
      command: "echo MATCH",
      pattern: "MATCH",
      title: "lines",
    });
    expect(fake.watches[0]!.spec).toEqual({
      title: "lines",
      command: "sh",
      args: ["-c", "echo MATCH"],
      pattern: "MATCH",
      cwd: fake.home,
    });
    await fake.call("monitor", {
      op: "file",
      path: "ready",
      event: "modify",
      title: "file",
    });
    expect(fake.watches[1]!.spec).toEqual({
      title: "file",
      path: `${fake.home}/ready`,
      event: "modify",
    });
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("command watches enforce deny and confirmations before registration", async () => {
  const fake = setup();
  try {
    const guard = fake.shared.service<GuardService>("guard");
    guard.shellVerdict = () => ({ action: "deny", reason: "denied rule" });
    expect(
      (
        await fake.call("monitor", {
          op: "command",
          command: "echo ok",
          pattern: "ok",
        })
      ).isError,
    ).toBe(true);
    guard.shellVerdict = () => ({ action: "ask", reason: "confirm rule" });
    expect(
      (
        await fake.call("monitor", {
          op: "command",
          command: "echo ok",
          pattern: "ok",
        })
      ).isError,
    ).toBe(true);
    fake.hasUI = true;
    expect(
      (
        await fake.call("monitor", {
          op: "command",
          command: "echo ok",
          pattern: "ok",
        })
      ).isError,
    ).toBe(true);
    expect(fake.watches).toHaveLength(0);
    fake.answers.confirm = true;
    const command = "echo exact";
    let confirmed = "";
    const context = fake.context();
    context.ui.confirm = async (_title, message) => {
      confirmed = message;
      return true;
    };
    const result = await fake.tools
      .get("monitor")!
      .execute(
        { op: "command", command, pattern: "exact" },
        { ...context, toolCallId: "test", update() {} },
      );
    expect(result.isError).toBeUndefined();
    expect(confirmed).toBe(command);
    expect(fake.watches).toHaveLength(1);
    expect(fake.shared.service<WaitingService>("waiting").pending().total).toBe(
      1,
    );
    await fake.call("monitor", {
      op: "stop",
      id: (result.details as { id: string }).id,
    });
    expect(fake.shared.service<WaitingService>("waiting").pending().total).toBe(
      0,
    );
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
