import { expect, test } from "bun:test";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { guard } from "../../src/guard/index.ts";
import { launchers } from "../../src/screen/backend.ts";
import { screen } from "../../src/screen/index.ts";
import { createFake } from "../support/fake-api.ts";
import { Backend } from "./fake.ts";

test("RPC EOF stops a live helper without a capture or session_shutdown", async () => {
  const fake = createFake(guard);
  const backend = new Backend();
  const input = new PassThrough();
  const stdin = process.stdin;
  const launcher = launchers[process.platform];
  const ssh = ["SSH_CLIENT", "SSH_CONNECTION", "SSH_TTY"].map(
    (key) => [key, process.env[key]] as const,
  );
  try {
    Object.defineProperty(process, "stdin", { value: input });
    launchers[process.platform] = async () => ({
      file: "synthetic",
      args: [],
      cwd: fake.home,
      env: {},
      connect: async () => backend,
    });
    for (const [key] of ssh) delete process.env[key];
    fake.mode = "rpc";
    fake.setSettings("screen", { enabled: true });
    screen.setup(fake.api, fake.shared);
    await fake.fire("session_start", { reason: "startup" });
    await fake.call("screen", { action: "status", args: {} });
    expect(backend.events).toContain("probe");
    expect(backend.blocked).toBe(false);

    const ended = once(input, "end");
    input.resume();
    input.end();
    await ended;
    expect(backend.blocked).toBe(true);
  } finally {
    for (const [key, value] of ssh) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    Object.defineProperty(process, "stdin", { value: stdin });
    if (launcher) launchers[process.platform] = launcher;
    else delete launchers[process.platform];
    input.destroy();
    await fake.fire("session_shutdown", { reason: "quit" });
    fake.dispose();
  }
});
