import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { signalOwnGroup } from "../../src/background/process.ts";
import { birthOf } from "../../src/core/process.ts";

// Windows does not tell when a process began.
test.skipIf(process.platform === "win32")("a group is signalled only while its pid belongs to the process that was started", async () => {
  // It stands for the process that got the pid of an ended command.
  const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  const exited = once(child, "exit");
  const pid = child.pid!;
  const birth = birthOf(pid)!;
  try {
    // One tick or, on macOS, more than the tolerated two seconds before it.
    const earlier = birth.replace(/\d+$/, (moment) => String(Number(moment) - (birth.startsWith("ps:") ? 10 : 1)));
    expect(signalOwnGroup({ pid, birth: earlier }, "SIGKILL")).toBe(true);
    // Had the first signal been sent, the process would have ended by SIGKILL.
    expect(signalOwnGroup({ pid, birth }, "SIGTERM")).toBe(true);
    const [, signal] = await exited;
    expect(signal).toBe("SIGTERM");
  } finally {
    child.kill("SIGKILL");
  }
});
