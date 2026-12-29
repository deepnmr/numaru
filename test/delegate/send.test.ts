import { expect, test } from "bun:test";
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
