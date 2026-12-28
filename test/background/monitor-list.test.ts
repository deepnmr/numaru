import { expect, test } from "bun:test";
import { text } from "../support/fake-api.ts";
import { setup } from "./support.ts";

test("list shows id title kind and stop removes and records it", async () => {
  const fake = setup();
  try {
    const result = await fake.call("monitor", {
      op: "command",
      command: "cat",
      pattern: "READY",
      title: "server",
    });
    const { id } = result.details as { id: string };
    expect(
      JSON.parse(text(await fake.call("monitor", { op: "list" }))),
    ).toEqual([{ id, title: "server", kind: "command" }]);
    await fake.call("monitor", { op: "stop", id });
    expect(fake.watches[0]!.stopped).toBe(true);
    expect(
      JSON.parse(text(await fake.call("monitor", { op: "list" }))),
    ).toEqual([]);
    expect(fake.entries.at(-1)!.data).toMatchObject({ id, stopped: true });
  } finally {
    await fake.fire("session_shutdown", {});
    fake.dispose();
  }
});
