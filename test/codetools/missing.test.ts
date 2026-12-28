import { expect, test } from "bun:test";
import { text } from "../support/fake-api.ts";
import { alive, dispose, fixture, pids } from "./support.ts";

test("missing executable returns an install instruction within ten seconds", async () => {
  const fake = fixture();
  try {
    fake.setSettings("codetools", {
      servers: {
        typescript: {
          command: "numaru-impossible-server",
          args: [],
          extensions: [".ts"],
        },
      },
    });
    const start = Date.now();
    const result = await fake.call("code_diagnostics", { path: "main.ts" });
    expect(Date.now() - start).toBeLessThan(10000);
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("numaru-impossible-server");
    expect(text(result)).toContain("Install:");
  } finally {
    await dispose(fake);
  }
});

test("unanswered initialize times out and kills the server", async () => {
  const fake = fixture("never");
  try {
    fake.setSettings("codetools", { timeoutMs: 150 });
    const result = await fake.call("code_diagnostics", { path: "main.ts" });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("timed out");
    expect(pids(fake)).toHaveLength(1);
    expect(alive(pids(fake)[0]!)).toBe(false);
  } finally {
    await dispose(fake);
  }
});

test("each request times out after initialize and terminates the process", async () => {
  const fake = fixture("stall-definition");
  try {
    fake.setSettings("codetools", { timeoutMs: 150 });
    const result = await fake.call("code_definition", {
      path: "main.ts",
      line: 1,
      column: 1,
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("timed out: textDocument/definition");
    await fake.fire("session_shutdown", {});
    expect(alive(pids(fake)[0]!)).toBe(false);
  } finally {
    await dispose(fake);
  }
});
