import { expect, spyOn, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { text, type Fake } from "../support/fake-api.ts";
import { dispose, fixture, pids } from "./support.ts";

const diagnose = async (fake: Fake) => text(await fake.call("code_diagnostics", { path: "main.ts" }));
const put = (fake: Fake, content: string) => writeFileSync(join(fake.home, "main.ts"), content);

async function using(mode: string, run: (fake: Fake) => Promise<void>, waitMs = 600): Promise<void> {
  const fake = fixture(mode);
  fake.setSettings("codetools", { diagnosticsWaitMs: waitMs });
  try {
    await run(fake);
  } finally {
    await dispose(fake);
  }
}

test("a server that says nothing is not reported as a file without problems", () =>
  using("silent", async (fake) => {
    const result = await fake.call("code_diagnostics", { path: "main.ts" });
    expect(text(result)).toMatch(/main\.ts: not confirmed: .*600 ms/);
    expect((result.details as { silent: string[] }).silent).toHaveLength(1);
  }));

test("problems of an earlier text are marked as such", () =>
  using("only-first", async (fake) => {
    put(fake, "first problem");
    expect(await diagnose(fake)).not.toContain("not confirmed");
    put(fake, "second");
    const later = await diagnose(fake);
    expect(later).toContain("not confirmed");
    expect(later).toContain("first problem");
  }));

test("an answer that names an older version does not count for the new text", async () => {
  await using("older-version", async (fake) => {
    await diagnose(fake);
    put(fake, "new");
    expect(await diagnose(fake)).toContain("comes from an earlier text");
  });
  await using("older-first", async (fake) => {
    await diagnose(fake);
    put(fake, "new text");
    const answer = await diagnose(fake);
    expect(answer).toContain("error new text");
    expect(answer).not.toContain("before");
  });
});

test("a bridge that keeps quiet about a file that stays clean is asked directly", () =>
  using("bridge", async (fake) => {
    put(fake, "one");
    expect(await diagnose(fake)).toBe("No results");
    put(fake, "two");
    expect(await diagnose(fake)).toBe("No results");
    put(fake, "wrong");
    expect(await diagnose(fake)).toContain("not confirmed");
  }));

test("servers with pull diagnostics are asked, and a refusal falls back to what they publish", async () => {
  await using("pull", async (fake) => {
    put(fake, "one");
    expect(await diagnose(fake)).toContain("error pulled one");
    expect(await diagnose(fake)).toContain("error pulled one");
    put(fake, "two");
    expect(await diagnose(fake)).toContain("error pulled two saved");
  });
  await using("pull-refused", async (fake) => {
    put(fake, "one");
    expect(await diagnose(fake)).toContain("error one");
  });
});

test("a server that died twice is started again after a minute", async () => {
  const fake = fixture();
  let now = Date.now();
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const define = () => fake.call("code_definition", { path: "main.ts", line: 1, column: 1 });
  const kill = async () => {
    const pid = pids(fake).at(-1)!;
    process.kill(pid, "SIGKILL");
    while ((await define()).isError !== true && pids(fake).at(-1) === pid);
  };
  try {
    await define();
    await kill();
    await define();
    expect(pids(fake)).toHaveLength(2);
    await kill();
    expect(text(await define())).toMatch(/started again on a call in \d+ seconds/);
    now += 60_001;
    expect((await define()).isError).toBeUndefined();
    expect(pids(fake)).toHaveLength(3);
  } finally {
    clock.mockRestore();
    await dispose(fake);
  }
});
