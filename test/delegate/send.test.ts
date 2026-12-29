import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "../../src/core/lock.ts";
import { birthOf } from "../../src/core/process.ts";
import { fixture, gate } from "./support.ts";
import type { DelegateService } from "../../src/services.ts";

test("send reaches running child and rejects finished tasks", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    const id = fake.shared
      .service<DelegateService>("delegate")
      .start({ prompt: "work" });
    await started.promise;
    expect(
      (await fake.call("task_send", { id, text: "change" })).isError,
    ).not.toBe(true);
    expect(fake.children[0]?.steered).toEqual(["change"]);
    done.resolve("done");
    await fake.jobs[0]?.job.result();
    expect((await fake.call("task_send", { id, text: "late" })).isError).toBe(
      true,
    );
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("a message that comes while the helper ends is not reported as sent", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    const service = fake.shared.service<DelegateService>("delegate");
    const id = service.start({ prompt: "work" });
    await started.promise;
    let sent: boolean | undefined;
    // The engine marks the child as ended before this module hears of its result.
    fake.children[0]?.onOutput(() => (sent = service.send(id, "too late")));
    done.resolve("done");
    await fake.jobs[0]?.job.result();
    expect(sent).toBe(false);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("a cancelled message to a team member does not wait for a mailbox that another process holds", async () => {
  const sleeper = Bun.spawn(["sleep", "30"]);
  const fake = fixture({
    name: "team",
    setup(_api, shared) {
      const lock = join(shared.agentDir(), "mailbox.lock");
      mkdirSync(shared.agentDir(), { recursive: true });
      writeFileSync(lock, `${sleeper.pid} 00000000-0000-4000-8000-000000000000 ${birthOf(sleeper.pid)} ${Date.now()}`);
      shared.provide("team", {
        send: async () => withLock(lock, () => ({ text: "sent", details: {}, failed: false }), { waitMs: 10_000 }),
      });
    },
  });
  try {
    const began = Date.now();
    await expect(fake.call("task_send", { to: "member", text: "hello" }, AbortSignal.abort())).rejects.toThrow("The call was cancelled while it waited");
    expect(Date.now() - began).toBeLessThan(1000);
  } finally {
    sleeper.kill();
    fake.dispose();
  }
});
