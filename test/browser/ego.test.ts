import { expect, test } from "bun:test";
import { browser } from "../../src/browser/index.ts";
import { createFake } from "../support/fake-api.ts";
import { data } from "./support.ts";
import { fakeEgo } from "./fake-ego.ts";

test("ego asks before a private address and takes whole pages", async () => {
  const fake = createFake(browser);
  const executable = fakeEgo(fake.home);
  const saved = process.env.PATH;
  process.env.PATH = `${executable.bin}:${saved}`;
  fake.setSettings("browser", { engine: "ego" });
  try {
    fake.hasUI = true;
    fake.answers.confirm = false;
    const refused = await fake.call("browser", { op: "open", url: "http://192.168.0.1/" });
    expect(refused.isError).toBe(true);
    expect(executable.commands()).not.toContain("192.168.0.1");
    fake.answers.confirm = true;
    expect((await fake.call("browser", { op: "open", url: "http://192.168.0.1/" })).isError).not.toBe(true);
    expect(executable.commands()).toContain("192.168.0.1");
    await fake.call("browser", { op: "screenshot", fullPage: true });
    expect(executable.commands()).toContain("fullPage: true");
  } finally {
    process.env.PATH = saved;
    fake.dispose();
  }
});

test("ego uses only one new numaru task space and finishes keeping nothing", async () => {
  const fake = createFake(browser);
  const executable = fakeEgo(fake.home);
  const saved = process.env.PATH;
  process.env.PATH = `${executable.bin}:${saved}`;
  fake.setSettings("browser", { engine: "ego" });
  try {
    await fake.call("browser", { op: "open", url: "http://127.0.0.1/" });
    const snapshot = data(await fake.call("browser", { op: "snapshot" }));
    await fake.call("browser", { op: "click", ref: snapshot.elements[0]!.ref });
    const fresh = data(await fake.call("browser", { op: "snapshot" }));
    await fake.call("browser", {
      op: "type",
      ref: fresh.elements[1]!.ref,
      text: "hello",
    });
    await fake.fire("session_shutdown", {});
    const log = executable.commands();
    expect(log).toContain("createTaskSpace");
    expect(log).toContain("numaru-");
    expect(log).toContain("useTaskSpace");
    expect(log).toContain("finish({ keep: [] })");
    for (const forbidden of [
      "listTaskSpaces",
      "task.tabs",
      "task.pages",
      "userPage",
      "cookies",
      "localStorage",
      "Browser.close",
      "activate",
    ])
      expect(log).not.toContain(forbidden);
  } finally {
    process.env.PATH = saved;
    fake.dispose();
  }
});
