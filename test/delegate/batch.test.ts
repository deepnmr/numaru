import { expect, test } from "bun:test";
import { fixture, gate } from "./support.ts";
import type { DelegateService } from "../../src/services.ts";

test("six tasks obey cap two and preserve request order including failure", async () => {
  const fake = fixture();
  try {
    fake.setSettings("delegate", { maxConcurrent: 2 });
    const gates = Array.from({ length: 6 }, () => gate<string>());
    const starts = Array.from({ length: 6 }, () => gate<void>());
    let active = 0,
      peak = 0;
    fake.childScript = async (options) => {
      const index = Number(options.prompt);
      active++;
      peak = Math.max(peak, active);
      starts[index]?.resolve();
      try {
        return (await gates[index]?.promise) ?? "";
      } finally {
        active--;
      }
    };
    const result = fake.shared
      .service<DelegateService>("delegate")
      .run(gates.map((_, index) => ({ prompt: String(index) })));
    await starts[1]?.promise;
    expect(fake.children).toHaveLength(2);
    gates[1]?.resolve("one");
    await starts[2]?.promise;
    gates[2]?.reject(new Error("original failure"));
    await starts[3]?.promise;
    gates[3]?.resolve("three");
    await starts[4]?.promise;
    gates[4]?.resolve("four");
    await starts[5]?.promise;
    gates[5]?.resolve("five");
    gates[0]?.resolve("zero");
    const outcomes = await result;
    expect(peak).toBe(2);
    expect(outcomes.map((item) => item.text)).toEqual([
      "zero",
      "one",
      "",
      "three",
      "four",
      "five",
    ]);
    expect(outcomes[2]).toMatchObject({
      state: "failed",
      error: "original failure",
    });
  } finally {
    fake.dispose();
  }
});
