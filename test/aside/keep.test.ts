import { expect, test } from "bun:test";
import { createFake } from "../support/fake-api.ts";
import { createAside } from "../../src/aside/index.ts";
test("only keep adds last answer nextTurn and close clears answers", async () => {
  let count = 0;
  const fake = createFake(createAside(async () => `answer ${++count}`));
  try {
    await fake.run("aside");
    expect(fake.notes.at(-1)?.message).toContain("Usage");
    for (let i = 0; i < 12; i++) await fake.run("aside", "question");
    expect(fake.sent).toHaveLength(0);
    await fake.run("aside", "keep");
    expect(fake.sent[0]?.text).toBe("answer 12");
    expect(fake.sent[0]?.options).toEqual({ deliverAs: "nextTurn" });
    await fake.run("aside", "close");
    await fake.run("aside", "keep");
    expect(fake.sent).toHaveLength(1);
    expect(fake.notes.at(-1)?.message).toContain("No aside");
  } finally {
    fake.dispose();
  }
});
