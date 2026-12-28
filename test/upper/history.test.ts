import { afterEach, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { upper } from "../../src/upper/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());
function fixture() {
  fake = createFake(waiting, upper);
  const dir = join(fake.shared.agentDir(), "sessions", "project");
  mkdirSync(dir, { recursive: true });
  for (const [id, timestamp] of [
    ["one", "2020-01-01"],
    ["two", "2020-01-02"],
  ]) {
    writeFileSync(
      join(dir, `${id}.jsonl`),
      [
        { type: "session", id, cwd: fake.home, timestamp },
        {
          type: "message",
          timestamp,
          message: {
            role: "user",
            content: [
              { type: "text", text: `Needle ${id} sk-${"z".repeat(30)}` },
            ],
          },
        },
        {
          type: "message",
          timestamp,
          message: {
            role: "assistant",
            content: [{ type: "text", text: "reply" }],
          },
        },
        {
          type: "message",
          timestamp,
          message: {
            role: "toolResult",
            toolName: "read",
            content: [{ type: "text", text: "huge private output" }],
          },
        },
      ]
        .map((record) => JSON.stringify(record))
        .join("\n") + "\n",
    );
  }
  return dir;
}
test("history lists newest metadata, reads ranges, summarizes tools and redacts", async () => {
  fixture();
  const listed = JSON.parse(
    text(await fake.call("session_history", { op: "list", limit: 1 })),
  );
  expect(listed).toHaveLength(1);
  expect(listed[0]).toMatchObject({
    id: "two",
    cwd: fake.home,
    start: "2020-01-02",
    messages: 3,
  });
  const read = text(
    await fake.call("session_history", {
      op: "read",
      session: "one",
      limit: 10,
    }),
  );
  expect(read).toContain("masked:provider-key");
  expect(read).not.toContain("z".repeat(30));
  expect(read).toContain("tool read:");
  expect(read).not.toContain("huge private output");
  const range = JSON.parse(
    text(
      await fake.call("session_history", {
        op: "read",
        session: "one",
        from: 1,
        limit: 1,
      }),
    ),
  );
  expect(range.messages[0].text).toBe("reply");
  const search = JSON.parse(
    text(
      await fake.call("session_history", {
        op: "search",
        query: "nEeDlE",
        limit: 1,
      }),
    ),
  );
  expect(search).toHaveLength(1);
  expect(search[0]).toMatchObject({ session: "two", role: "user" });
});
test("history refuses traversal and symlink escapes", async () => {
  const dir = fixture();
  const outside = join(fake.home, "outside.jsonl");
  writeFileSync(outside, "OUTSIDE_HISTORY_CONTENT");
  symlinkSync(outside, join(dir, "escape.jsonl"));
  expect(
    (await fake.call("session_history", { op: "read", session: outside }))
      .isError,
  ).toBe(true);
  expect(
    (
      await fake.call("session_history", {
        op: "read",
        session: "project/escape.jsonl",
      })
    ).isError,
  ).toBe(true);
  expect(
    text(await fake.call("session_history", { op: "list" })),
  ).not.toContain("OUTSIDE_HISTORY_CONTENT");
});
test("history bounds damaged giant lines and uses optional guard", async () => {
  const dir = fixture();
  fake.shared.provide("guard", {
    redact: (value: string) => ({
      text: value.replaceAll("Needle", "CUSTOM"),
      masked: 1,
    }),
  });
  expect(
    text(await fake.call("session_history", { op: "read", session: "one" })),
  ).toContain("CUSTOM");
  writeFileSync(join(dir, "huge.jsonl"), "x".repeat(1024 * 1024 + 1));
  const list = await fake.call("session_history", { op: "list" });
  expect(list.isError).not.toBe(true);
  expect(text(list)).toContain('"id":"one"');
  expect(fake.notes).toEqual([]);
});
