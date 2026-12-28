import { expect, test } from "bun:test";
import { admin } from "../../src/admin/index.ts";
import { createFake } from "../support/fake-api.ts";
test("usage sums assistant usage only and restores the session ledger on resume", async () => {
  const fake = createFake(admin);
  try {
    await fake.fire("message_end", {
      message: { role: "assistant", usage: { input: 10, output: 4 } },
    });
    await fake.fire("message_end", {
      message: { role: "toolResult", usage: { input: 100, output: 100 } },
    });
    await fake.fire("message_end", {
      message: { role: "assistant", usage: { input: 20, output: 8 } },
    });
    await fake.run("usage");
    expect(fake.notes.at(-1)?.message).toBe(
      "2 answers; input 30 tokens; output 12 tokens",
    );
    expect(
      fake.entries.filter((entry) => entry.type === "numaru:usage"),
    ).toHaveLength(2);
    await fake.fire("session_start", { reason: "resume" });
    await fake.run("usage");
    expect(fake.notes.at(-1)?.message).toBe(
      "2 answers; input 30 tokens; output 12 tokens",
    );
  } finally {
    fake.dispose();
  }
});
