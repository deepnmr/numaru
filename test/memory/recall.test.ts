import { afterEach, expect, test } from "bun:test";
import { memory } from "../../src/memory/index.ts";
import type { MemoryService } from "../../src/services.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

async function promptFor(prompt: string): Promise<string> {
  const results = await fake.fire("before_agent_start", {
    systemPrompt: "BASE",
    prompt,
  });
  // The prompt itself stays the same for the provider's cache; matches go along as a hidden message.
  const system = results.findLast((result) => result?.systemPrompt !== undefined)?.systemPrompt ?? "BASE";
  const message = results.findLast((result) => result?.message !== undefined)?.message;
  expect(message?.display ?? false).toBe(false);
  return `${system}${message ? `\n${message.content}` : ""}`;
}

test("automatic recall names at most three best matches in rank order without bodies", async () => {
  fake = createFake(memory);
  const service = fake.shared.service<MemoryService>("memory");
  service.save({
    name: "body-only",
    description: "Extra",
    body: "orbit secretbodymarker",
  });
  service.save({
    name: "description-hit",
    description: "Orbit",
    body: "secretbodymarker",
  });
  service.save({
    name: "orbit-title",
    description: "Title",
    body: "secretbodymarker",
  });
  service.save({
    name: "orbit-best",
    description: "Orbit best",
    body: "secretbodymarker",
  });
  const prompt = await promptFor("orbit");
  const block = prompt
    .split("Possibly relevant to this request:\n")[1]!
    .split("\n")
    .slice(0, 3);
  // The same ranking as Kibitzer's: an earlier place of the word is better, then the name decides.
  expect(block).toEqual([
    "orbit-best - Orbit best",
    "orbit-title - Title",
    "body-only - Extra",
  ]);
  expect(prompt).not.toContain("secretbodymarker");
});

test("no matches, no user text and recall disabled leave the listing unchanged", async () => {
  fake = createFake(memory);
  fake.shared
    .service<MemoryService>("memory")
    .save({ name: "orbit-note", description: "Orbit", body: "bodymarker" });
  const baseline = await fake.systemPrompt();
  expect(await promptFor("unrelated")).toBe(baseline);
  expect(await promptFor("")).toBe(baseline);
  expect(await promptFor("orbit")).toContain(
    "Possibly relevant to this request:",
  );
  fake.setSettings("memory", { recall: false });
  expect(await promptFor("orbit")).toBe(baseline);
  // A matching request must not contaminate a later unmatched turn.
  fake.setSettings("memory", { recall: true });
  expect(await promptFor("unrelated")).toBe(baseline);
});

test("a request of common words recalls nothing, and a Korean word with a particle finds its note", async () => {
  fake = createFake(memory);
  const service = fake.shared.service<MemoryService>("memory");
  service.save({ name: "release-script", description: "Run the release script from the root", body: "It is the only way." });
  service.save({ name: "memory-rules", description: "메모리 정리 규칙", body: "오래된 노트는 보관한다" });
  expect(await promptFor("what is the plan")).not.toContain("Possibly relevant");
  expect(await promptFor("메모리를 정리해줘")).toContain("Possibly relevant to this request:\nmemory-rules - 메모리 정리 규칙");
  expect(await promptFor("please run the release script")).toContain("release-script - Run the release script from the root");
});
