import { expect, test } from "bun:test";
import { createBackend } from "../../src/browser/playwright.ts";
import { browserExecutable, data, fixture } from "./support.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("visible semantics require consent despite an unrelated accessible name", async () => {
  const fake = fixture();
  try {
    await fake.call("browser", {
      op: "open",
      url: "data:text/html,<button aria-label='Continue'>Publish</button>",
    });
    const ref = data(await fake.call("browser", { op: "snapshot" }))
      .elements[0]!.ref;
    expect((await fake.call("browser", { op: "click", ref })).isError).toBe(
      true,
    );
    fake.hasUI = true;
    fake.answers.confirm = true;
    expect((await fake.call("browser", { op: "click", ref })).isError).not.toBe(
      true,
    );
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});

test("changed live semantics invalidate inspected targets", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-semantics-"));
  const backend = await createBackend(root, {
    engine: "playwright",
    executablePath: browserExecutable(),
    confirmPatterns: [],
  });
  try {
    await backend.open(
      "data:text/html,<button>Continue</button><script>Object.defineProperty(document,'title',{get(){queueMicrotask(()=>document.querySelector('button').textContent='Publish');return 'Fixture'}})</script>",
    );
    const page = await backend.snapshot();
    await expect(backend.validate(page.elements[0]!.ref)).rejects.toThrow(
      "Element changed",
    );
  } finally {
    await backend.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("private destinations require consent while local previews remain usable", async () => {
  const fake = fixture();
  try {
    const result = await fake.call("browser", {
      op: "open",
      url: "http://192.168.1.2/fixture",
    });
    expect(result.isError).toBe(true);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});
