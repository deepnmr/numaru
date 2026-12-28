import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { records } from "../../src/flow/index.ts";
import { fixture } from "./support.ts";
test("ledger records command exit and existing project file; refuses absent evidence PASS", async () => {
  const { fake, save } = fixture(["PASS 1\nPASS 2", "PASS 1\nPASS 2"]);
  try {
    save();
    writeFileSync(join(fake.home, "result"), "ok");
    expect(
      (
        await fake.call("evidence", {
          plan: "example",
          criterion: 1,
          kind: "command",
          command: "check",
          exitCode: 0,
        })
      ).isError,
    ).not.toBe(true);
    expect(
      (
        await fake.call("evidence", {
          plan: "example",
          criterion: 1,
          kind: "file",
          path: "result",
        })
      ).isError,
    ).not.toBe(true);
    expect(
      (
        await fake.call("evidence", {
          plan: "example",
          criterion: 1,
          kind: "file",
          path: "missing",
        })
      ).isError,
    ).toBe(true);
    expect(
      (
        await fake.call("evidence", {
          plan: "example",
          criterion: 2,
          kind: "note",
          text: "PASS 2",
        })
      ).isError,
    ).toBe(true);
    await fake.run("verify", "example");
    expect(records(fake.home, "example").at(-1)?.text).toBe(
      "FAIL 2: no evidence recorded",
    );
    await fake.run("verify", "example");
    expect(records(fake.home, "example").at(-1)?.text).toBe(
      "FAIL 2: no evidence recorded",
    );
    expect(records(fake.home, "example")[0]?.exitCode).toBe(0);
  } finally {
    fake.dispose();
  }
});
