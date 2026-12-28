import { expect, test } from "bun:test";
import { fixture } from "./support.ts";

test("only requested skill bodies are passed and unknown skills fail before spawn", async () => {
  const fake = fixture({
    name: "skill-stand-in",
    setup(_api, shared) {
      shared.provide("skills", {
        body: (name: string) =>
          name === "known"
            ? "SKILL BODY"
            : name === "unused"
              ? "UNUSED BODY"
              : undefined,
      });
    },
  });
  try {
    await fake.call("task", { tasks: [{ prompt: "work", skills: ["known"] }] });
    expect(fake.children[0]?.options.instructions).toContain("SKILL BODY");
    expect(fake.children[0]?.options.instructions).not.toContain("UNUSED BODY");
    expect(
      (
        await fake.call("task", {
          tasks: [{ prompt: "work", skills: ["missing"] }],
        })
      ).details,
    ).toMatchObject([{ state: "failed", error: "Unknown skill: missing" }]);
    expect(fake.children).toHaveLength(1);
  } finally {
    fake.dispose();
  }
});

test("missing skills service produces a clear error without a child", async () => {
  const fake = fixture();
  try {
    const result = await fake.call("task", {
      tasks: [{ prompt: "work", skills: ["known"] }],
    });
    expect(JSON.stringify(result)).toContain("skills feature is unavailable");
    expect(fake.children).toHaveLength(0);
  } finally {
    fake.dispose();
  }
});
