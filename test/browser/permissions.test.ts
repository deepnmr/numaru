import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { data, fixture } from "./support.ts";

test("outside workspace file navigation requires confirmation", async () => {
  const fake = fixture();
  const outside = mkdtempSync(join(tmpdir(), "browser-outside-"));
  const path = join(outside, "fixture.html");
  writeFileSync(path, "<h1>Local fixture</h1>");
  try {
    expect(
      (
        await fake.call("browser", {
          op: "open",
          url: pathToFileURL(path).href,
        })
      ).isError,
    ).toBe(true);
    fake.hasUI = true;
    fake.answers.confirm = true;
    expect(
      (
        await fake.call("browser", {
          op: "open",
          url: pathToFileURL(path).href,
        })
      ).isError,
    ).not.toBe(true);
    const inside = join(fake.home, "fixture.html");
    writeFileSync(inside, "<h1>Workspace fixture</h1>");
    fake.hasUI = false;
    expect(
      (
        await fake.call("browser", {
          op: "open",
          url: pathToFileURL(inside).href,
        })
      ).isError,
    ).not.toBe(true);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
    rmSync(outside, { recursive: true, force: true });
  }
});

test("outside workspace HTML rendering requires confirmation", async () => {
  const fake = fixture();
  const outside = mkdtempSync(join(tmpdir(), "render-outside-"));
  const path = join(outside, "fixture.html");
  writeFileSync(path, "<h1>Local fixture</h1>");
  try {
    expect((await fake.call("html_render", { path })).isError).toBe(true);
    fake.hasUI = true;
    fake.answers.confirm = true;
    expect((await fake.call("html_render", { path })).isError).not.toBe(true);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
    rmSync(outside, { recursive: true, force: true });
  }
});

test("keyboard button activation requires confirmation", async () => {
  const fake = fixture();
  try {
    await fake.call("browser", {
      op: "open",
      url: "data:text/html,<button>Delete</button>",
    });
    const ref = data(await fake.call("browser", { op: "snapshot" }))
      .elements[0]!.ref;
    for (const key of ["Space", "Enter", "Control+Enter"])
      expect(
        (await fake.call("browser", { op: "press", ref, key })).isError,
      ).toBe(true);
  } finally {
    await fake.call("browser", { op: "close" });
    fake.dispose();
  }
});
