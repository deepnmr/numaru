import { expect, test } from "bun:test";
import { fixture } from "./support.ts";

test("selected category instructions are appended only to that child's instructions", async () => {
  const fake = fixture();
  try {
    fake.setSettings("delegate", {
      categoryInstructions: { special: "CATEGORY BODY", other: "UNRELATED" },
    });
    await fake.call("task", {
      tasks: [{ prompt: "work", category: "special" }],
    });
    expect(fake.children[0]?.options.instructions).toContain("CATEGORY BODY");
    expect(fake.children[0]?.options.instructions).not.toContain("UNRELATED");
  } finally {
    fake.dispose();
  }
});
