import { expect, test } from "bun:test";
import { alive, setup, tree } from "./support.ts";

test("shutdown awaits process groups and leaves zero pids", async () => {
  const fake = setup();
  try {
    const run = await tree(fake);
    expect(alive(run.pid)).toBe(true);
    expect(alive(run.child)).toBe(true);
    await fake.fire("session_shutdown", {});
    expect(alive(run.pid)).toBe(false);
    expect(alive(run.child)).toBe(false);
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});

test("shutdown also awaits a kill already in progress", async () => {
  const fake = setup();
  try {
    const run = await tree(fake);
    const killing = fake.call("bg_kill", { id: run.id });
    await fake.fire("session_shutdown", {});
    expect(alive(run.pid)).toBe(false);
    expect(alive(run.child)).toBe(false);
    await killing;
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
