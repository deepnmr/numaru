import { expect, test } from "bun:test";
import { done, setup, start } from "./support.ts";

test("completion delivers exit code and output tail exactly once", async () => {
  const fake = setup();
  try {
    const { id } = await start(fake, "echo MARK-DONE; exit 7");
    await done(fake, id);
    await done(fake, id);
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]!.text).toContain("exit code 7");
    expect(fake.sent[0]!.text).toContain("MARK-DONE");
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("killed commands deliver no completion", async () => {
  const fake = setup();
  try {
    const { id } = await start(fake, "cat");
    await fake.call("bg_kill", { id });
    await done(fake, id);
    expect(fake.sent).toHaveLength(0);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
