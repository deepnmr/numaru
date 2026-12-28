import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { waiting } from "../../src/core/waiting.ts";
import { upper } from "../../src/upper/index.ts";
import { createFake, text } from "../support/fake-api.ts";

for (const op of ["list", "read", "search"]) {
  test(`${op} requires approval for a recorded link before and after retargeting`, async () => {
    const fake = createFake(waiting, upper), other = createFake();
    try {
      const folder = join(fake.shared.agentDir(), "sessions");
      mkdirSync(folder, { recursive: true });
      const link = join(other.home, "alias");
      symlinkSync(other.home, link, "dir");
      writeFileSync(join(folder, "old.jsonl"), [
        JSON.stringify({ type: "session", id: "old", cwd: link }),
        JSON.stringify({ type: "message", message: { role: "user", content: "ONLY_A" } }),
      ].join("\n") + "\n");
      const query = (crossWorkspace = false) => fake.call("session_history", {
        op, session: "old", query: "ONLY_A", crossWorkspace,
      });
      const denied = async () => {
        const result = await query();
        if (op === "read") {
          expect(result.isError).toBe(true);
          expect(text(result)).toContain("Session not found");
        } else expect(text(result)).toBe("[]");
      };
      await denied();
      unlinkSync(link);
      symlinkSync(fake.home, link, "dir");
      await denied();
      expect((await query(true)).isError).toBe(true);
      fake.hasUI = true;
      fake.answers.confirm = false;
      expect((await query(true)).isError).toBe(true);
      fake.answers.confirm = true;
      await denied();
      expect(text(await query(true))).toContain(op === "list" ? '"id":"old"' : "ONLY_A");
      await denied();
    } finally {
      other.dispose();
      fake.dispose();
    }
  });
}

test("history excludes relative, linked, foreign and missing workspace records", async () => {
  const fake = createFake(waiting, upper), other = createFake();
  try {
    const folder = join(fake.shared.agentDir(), "sessions");
    mkdirSync(folder, { recursive: true });
    symlinkSync(fake.home, join(other.home, "local"), "dir");
    symlinkSync(other.home, join(other.home, "foreign"), "dir");
    for (const id of ["missing", "foreign", "local", "relative", "exact"]) {
      const cwd = id === "relative" ? relative(process.cwd(), fake.home)
        : id === "exact" ? fake.home : join(other.home, id);
      writeFileSync(join(folder, `${id}.jsonl`),
        JSON.stringify({ type: "session", id, cwd }) + "\n");
    }
    const list = await fake.call("session_history", { op: "list" });
    expect(JSON.parse(text(list)).map((row: { id: string }) => row.id)).toEqual(["exact"]);
    expect(fake.api.settings.get().trustedWorkspaces).toEqual([]);
  } finally {
    other.dispose();
    fake.dispose();
  }
});

test("history searches masked text and requires approval across workspaces", async () => {
  const fake = createFake(waiting, upper);
  try {
    const folder = join(fake.shared.agentDir(), "sessions");
    mkdirSync(folder, { recursive: true });
    for (const [id, cwd] of [
      ["local", fake.home],
      ["other", join(fake.home, "other")],
    ]) {
      writeFileSync(
        join(folder, `${id}.jsonl`),
        [
          { type: "session", id, cwd },
          {
            type: "message",
            message: {
              role: "user",
              content: "marker " + "sk-" + "q".repeat(400),
            },
          },
        ]
          .map((value) => JSON.stringify(value))
          .join("\n") + "\n",
      );
    }
    const listed = text(await fake.call("session_history", { op: "list" }));
    expect(listed).toContain('"id":"local"');
    expect(listed).not.toContain('"id":"other"');
    expect(
      text(
        await fake.call("session_history", {
          op: "search",
          query: "q".repeat(30),
        }),
      ),
    ).toBe("[]");
    expect(
      (await fake.call("session_history", { op: "list", crossWorkspace: true }))
        .isError,
    ).toBe(true);
    fake.hasUI = true;
    fake.answers.confirm = true;
    expect(
      text(
        await fake.call("session_history", {
          op: "list",
          crossWorkspace: true,
        }),
      ),
    ).toContain('"id":"other"');
  } finally {
    fake.dispose();
  }
});
