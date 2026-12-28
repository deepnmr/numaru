import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { MemoryService, ReflectionService } from "../../src/services.ts";
import { fixture } from "./support.ts";
test("reflect saves only confirmed proposals and writes proposals without a screen", async () => {
  for (const screen of [false, true])
    for (const confirm of [false, true]) {
      const { fake, calls } = fixture([
        JSON.stringify([
          { name: "note", description: "description", body: "body" },
        ]),
      ]);
      let saved = 0;
      fake.shared.provide<MemoryService>("memory", {
        save(note) {
          saved++;
          return { ...note, scope: "global", path: "note", updatedAt: "now" };
        },
        read: () => undefined,
        list: () => [],
        search: () => [],
        remove: () => false,
      });
      try {
        fake.hasUI = screen;
        fake.answers.confirm = confirm;
        await fake.run("reflect");
        expect(calls[0]?.agent).toBe("explore");
        expect(saved).toBe(screen && confirm ? 1 : 0);
        if (!screen)
          expect(readdirSync(join(fake.home, ".numaru/reflect"))).toHaveLength(
            1,
          );
      } finally {
        fake.dispose();
      }
    }
});

test("with automatic memory, reflect hands over to it unless proposals are asked for", async () => {
  const { fake, calls } = fixture([JSON.stringify([])]);
  const asked: string[] = [];
  fake.shared.provide<ReflectionService>("reflection", { request: (args) => (asked.push(args), "started") });
  try {
    await fake.run("reflect", "the tests");
    expect(asked).toEqual(["the tests"]);
    expect(fake.notes.at(-1)!.message).toBe("started");
    expect(calls).toHaveLength(0);
    await fake.run("reflect", "--propose");
    expect(calls).toHaveLength(1);
  } finally {
    fake.dispose();
  }
});
