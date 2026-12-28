import { expect, test } from "bun:test";
import { fixture } from "./support.ts";

test("task returns child text, final state and answering model", async () => {
  const fake = fixture();
  try {
    const result = await fake.call("task", { tasks: [{ prompt: "one" }] });
    expect(result.details).toMatchObject([
      {
        text: "done: one",
        state: "completed",
        answered: { provider: "fake", id: "main" },
      },
    ]);
  } finally {
    fake.dispose();
  }
});
