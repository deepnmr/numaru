import { expect, test } from "bun:test";
import { browser } from "../../src/browser/index.ts";
import { fixture } from "../delegate/support.ts";
import type { DelegateService } from "../../src/services.ts";

test("delegate children do not receive browser render screen or image tools by default", async () => {
  const fake = fixture(browser);
  try {
    const outcome = await fake.shared
      .service<DelegateService>("delegate")
      .run([{ prompt: "Read the local file" }]);
    expect(outcome[0]?.state).toBe("completed");
    expect(fake.children).toHaveLength(1);
    for (const name of ["browser", "html_render", "screen", "image"])
      expect(fake.children[0]!.options.tools ?? []).not.toContain(name);
  } finally {
    fake.dispose();
  }
});
