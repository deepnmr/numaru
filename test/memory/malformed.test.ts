import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { memory } from "../../src/memory/index.ts";
import type { MemoryService } from "../../src/services.ts";
import { createFake } from "../support/fake-api.ts";

test("line separators round trip and malformed notes cannot disable listing", () => {
  const fake = createFake(memory);
  try {
    const service = fake.shared.service<MemoryService>("memory");
    service.save({
      name: "valid-note",
      description: "first\u2028second\u2029third",
      body: "body",
    });
    const broken = service.save({
      name: "broken-note",
      description: "normal",
      body: "body",
    });
    writeFileSync(broken.path, "invalid metadata");
    expect(service.list().map((note) => note.name)).toEqual(["valid-note"]);
    expect(service.read("valid-note")?.note.description).toBe(
      "first\u2028second\u2029third",
    );
  } finally {
    fake.dispose();
  }
});
