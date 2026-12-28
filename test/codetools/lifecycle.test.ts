import { expect, test } from "bun:test";
import { alive, dispose, fixture, pids } from "./support.ts";

test("session shutdown leaves no language server process", async () => {
  const fake = fixture();
  try {
    await fake.call("code_diagnostics", { path: "main.ts" });
    const ids = pids(fake);
    expect(ids).toHaveLength(1);
    expect(alive(ids[0]!)).toBe(true);
    await fake.fire("session_shutdown", {});
    for (const pid of ids) expect(alive(pid)).toBe(false);
  } finally {
    await dispose(fake);
  }
});

test("a dead server restarts once and a second death returns an error", async () => {
  const fake = fixture();
  try {
    await fake.call("code_diagnostics", { path: "main.ts" });
    // An explicit notification from process close is observed through the next request result.
    process.kill(pids(fake)[0]!, "SIGKILL");
    const initial = await fake.call("code_definition", {
      path: "main.ts",
      line: 1,
      column: 1,
    });
    if (initial.isError)
      await fake.call("code_definition", {
        path: "main.ts",
        line: 1,
        column: 1,
      });
    expect(pids(fake)).toHaveLength(2);
    process.kill(pids(fake)[1]!, "SIGKILL");
    expect(
      (
        await fake.call("code_definition", {
          path: "main.ts",
          line: 1,
          column: 1,
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await fake.call("code_definition", {
          path: "main.ts",
          line: 1,
          column: 1,
        })
      ).isError,
    ).toBe(true);
    expect(pids(fake)).toHaveLength(2);
  } finally {
    await dispose(fake);
  }
});
