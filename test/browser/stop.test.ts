import { expect, test } from "bun:test";
import { browser } from "../../src/browser/index.ts";
import { createFake } from "../support/fake-api.ts";
import { data, fixture, url } from "./support.ts";

test("a stop by the person holds until their next message, whether it came by command, by the app or by an interruption", async () => {
  const fake = fixture();
  try {
    expect((await fake.call("browser", { op: "open", url })).isError).not.toBe(true);
    await fake.run("browser-stop");
    expect(fake.notes.at(-1)!.message).toContain("until your next message");
    const refused = await fake.call("browser", { op: "snapshot" });
    expect([refused.isError, data(refused).message]).toEqual([true, expect.stringContaining("Stopped by the user")]);
    expect(data(await fake.call("browser", { op: "status" }))).toMatchObject({ stopped: true, running: true });
    await fake.fire("input", { text: "go on", source: "extension" });
    expect((await fake.call("browser", { op: "snapshot" })).isError).toBe(true);
    await fake.fire("input", { text: "go on", source: "interactive" });
    expect((await fake.call("browser", { op: "snapshot" })).isError).not.toBe(true);
    expect(await fake.rpc.get("browser.stop")!({}, fake.context())).toEqual({ stopped: true });
    expect((await fake.call("browser", { op: "snapshot" })).isError).toBe(true);
    await fake.fire("input", { text: "again", source: "interactive" });
    const interrupted = new AbortController();
    interrupted.abort();
    expect(data(await fake.call("browser", { op: "snapshot" }, interrupted.signal)).message).toContain("Stopped by the user");
    expect((await fake.call("browser", { op: "snapshot" })).isError).toBe(true);
    expect((await fake.call("browser", { op: "close" })).isError).not.toBe(true);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});

test("without a stop nothing is held", async () => {
  const fake = createFake(browser);
  expect(data(await fake.call("browser", { op: "status" }))).toMatchObject({ running: false, stopped: false });
  fake.dispose();
});
