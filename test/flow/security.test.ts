import { expect, test } from "bun:test";
import { fixture } from "./support.ts";

test("editable reviewed status alone cannot authorize execution", async () => {
  const { fake, save } = fixture();
  try {
    save({ status: "reviewed" });
    await fake.run("work", "example");
    expect(fake.sent).toHaveLength(0);
    expect(fake.notes.at(-1)?.message).toContain("matching review approval");
    fake.hasUI = true;
    fake.answers.confirm = true;
    await fake.run("work", "example");
    expect(fake.sent).toHaveLength(1);
  } finally {
    fake.dispose();
  }
});

test("command evidence is explicitly unverified", async () => {
  const { fake, save } = fixture();
  try {
    save();
    const result = await fake.call("evidence", {
      plan: "example",
      criterion: 1,
      kind: "command",
      command: "check",
      exitCode: 0,
    });
    expect(result.details).toMatchObject({ verified: false });
  } finally {
    fake.dispose();
  }
});
