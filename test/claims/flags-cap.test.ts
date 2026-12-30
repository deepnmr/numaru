import { afterEach, expect, test } from "bun:test";
import { claims as feature, type ClaimsService } from "../../src/claims/index.ts";
import { createFake } from "../support/fake-api.ts";

let fake: ReturnType<typeof createFake> | undefined;
afterEach(() => fake?.dispose());

test("a reviewer gets the latest 20 claims that nothing supports, not more", async () => {
  fake = createFake(feature);
  fake.setSettings("claims", { nudge: true });
  await fake.fire("session_start", { reason: "startup" });
  await fake.fire("input", { text: "fix it", source: "interactive" });
  for (let at = 1; at <= 25; at++) {
    await fake.fire("message_end", { message: { role: "assistant", content: [{ type: "text", text: `Module ${at}: all tests pass.` }] } });
    await fake.fire("agent_before_settle", { outcome: "completed", entries: [], continue: false } as never);
  }
  const flagged = fake.shared.service<ClaimsService>("claims").flagged();
  expect(flagged.map((verdict) => verdict.claim.sentence)).toEqual(Array.from({ length: 20 }, (_, at) => `Module ${at + 6}: all tests pass.`));
  const input = { tasks: [{ prompt: "judge it", agent: "review" }] };
  await fake.fire("tool_call", { toolName: "task", toolCallId: "r", input });
  const [task] = input.tasks;
  expect(task!.prompt).toContain('"Module 25: all tests pass."');
  expect(task!.prompt).toContain('"Module 6: all tests pass."');
  expect(task!.prompt).not.toContain('"Module 5: all tests pass."');
});
