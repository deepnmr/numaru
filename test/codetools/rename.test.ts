import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dispose, fixture } from "./support.ts";

test("rename previews three edits across two files and leaves bytes unchanged", async () => {
  const fake = fixture();
  const names = ["main.ts", "other.ts"];
  const before = names.map((name) => readFileSync(join(fake.home, name)));
  try {
    const result = await fake.call("code_rename", {
      path: "main.ts",
      line: 1,
      column: 1,
      newName: "renamed",
    });
    expect(result.isError).toBeUndefined();
    const edits = (
      result.details as {
        edits: {
          file: string;
          range: { start: { line: number; column: number } };
          newText: string;
        }[];
      }
    ).edits;
    expect(edits).toHaveLength(3);
    expect(new Set(edits.map((edit) => edit.file)).size).toBe(2);
    expect(edits[0]!.range.start).toEqual({ line: 1, column: 1 });
    expect(edits.every((edit) => edit.newText === "renamed")).toBe(true);
    for (const [index, name] of names.entries())
      expect(readFileSync(join(fake.home, name))).toEqual(before[index]!);
  } finally {
    await dispose(fake);
  }
});
