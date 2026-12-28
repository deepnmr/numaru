import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { DelegateService } from "../../src/services.ts";

test("provider cap serializes that provider while another runs alongside", async () => {
  const fake = fixture({
    name: "routes",
    setup(_api, shared) {
      shared.provide("models", {
        chain: (category: string) => [{ provider: category, id: "main" }],
        strict: () => false,
        categories: () => ["p", "q"],
      });
    },
  });
  const first = gate<string>(),
    second = gate<string>(),
    other = gate<string>(),
    starts = [gate<void>(), gate<void>(), gate<void>()];
  try {
    fake.models = [
      { provider: "p", id: "main" },
      { provider: "q", id: "main" },
    ];
    fake.setSettings("delegate", { perProvider: { p: 1 }, maxConcurrent: 3 });
    let p = 0,
      peak = 0;
    fake.childScript = async (options) => {
      const index = Number(options.prompt);
      if (options.model?.provider === "p") {
        p++;
        peak = Math.max(peak, p);
      }
      starts[index]?.resolve();
      try {
        return (await [first, second, other][index]?.promise) ?? "";
      } finally {
        if (options.model?.provider === "p") p--;
      }
    };
    const result = fake.shared.service<DelegateService>("delegate").run([
      { prompt: "0", category: "p" },
      { prompt: "1", category: "p" },
      { prompt: "2", category: "q" },
    ]);
    await starts[2]?.promise;
    expect(fake.children).toHaveLength(2);
    expect(p).toBe(1);
    first.resolve("one");
    await starts[1]?.promise;
    second.resolve("two");
    other.resolve("other");
    await result;
    expect(peak).toBe(1);
  } finally {
    first.resolve("");
    second.resolve("");
    other.resolve("");
    fake.dispose();
  }
});
