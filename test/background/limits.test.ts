import { expect, test } from "bun:test";
import { text } from "../support/fake-api.ts";
import { done, setup, start } from "./support.ts";

test("output retains at most one MB, caps results and reports cuts", async () => {
  const fake = setup();
  try {
    const { id } = await start(fake, "head -c 1500000 /dev/zero | tr '\\0' x");
    await done(fake, id);
    const result = await fake.call("bg_output", { id });
    const details = result.details as {
      retainedBytes: number;
      droppedBytes: number;
    };
    expect(details.retainedBytes).toBeLessThanOrEqual(1048576);
    expect(details.droppedBytes).toBe(1500000 - 1048576);
    expect(text(result).length).toBeLessThanOrEqual(4000);
    expect(text(result)).toContain("cut");
    expect(text(await fake.call("bg_output", { id }))).not.toContain("xxx");
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("maxRunning limits concurrent commands", async () => {
  const fake = setup();
  try {
    fake.setSettings("background", { maxRunning: 1 });
    await start(fake, "cat");
    expect(
      (await fake.call("bg_run", { command: "echo second" })).isError,
    ).toBe(true);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
