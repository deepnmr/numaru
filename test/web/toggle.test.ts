import { expect, test } from "bun:test";
import { web } from "../../src/web/index.ts";
import { createFake } from "../support/fake-api.ts";

test("web tools exist exactly when web is set up", () => {
  for (const enabled of [false, true]) {
    const f = enabled ? createFake(web) : createFake();
    try {
      expect(f.tools.has("web_fetch")).toBe(enabled);
      expect(f.tools.has("web_search")).toBe(enabled);
      for (const tool of f.tools.values()) {
        expect(tool.parameters.additionalProperties).toBe(false);
        expect(tool.parameters.type).toBe("object");
      }
    } finally {
      f.dispose();
    }
  }
});
