import { expect, test } from "bun:test";
import { text } from "../support/fake-api.ts";
import { dispose, fixture } from "./support.ts";

test("document and workspace symbols contain names kinds and one-based locations", async () => {
  const fake = fixture();
  try {
    const doc = await fake.call("code_symbols", { path: "main.ts" });
    expect(text(doc)).toContain("first kind=12");
    expect(text(doc)).toContain("second kind=12");
    expect(text(doc)).toContain("main.ts:1:1");
    expect(text(await fake.call("code_symbols", { query: "first" }))).toContain(
      "first kind=12",
    );
  } finally {
    await dispose(fake);
  }
});
