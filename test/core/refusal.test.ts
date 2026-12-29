import { afterEach, expect, test } from "bun:test";
import { refused } from "../../src/core/refusal.ts";
import { waiting } from "../../src/core/waiting.ts";
import { goal } from "../../src/goal/index.ts";
import type { GoalService, TodoService } from "../../src/services.ts";
import { todo } from "../../src/todo/index.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
afterEach(() => fake?.dispose());

const answer = (more: object) => ({ role: "assistant", stopReason: "error", content: [], ...more });

test("a withheld answer is told from an error, a normal end and an abort", () => {
  for (const yes of [
    { rawStopReason: "refusal", errorMessage: "This is against the rules" },
    { rawStopReason: "sensitive" },
    { rawStopReason: "incomplete.content_filter" },
    { rawStopReason: "SAFETY" },
    { stopDetails: { type: "refusal" } },
    { stopReason: "toolUse", stopDetails: { type: "sensitive" } },
    { errorMessage: "The model refused to complete the request" },
    { errorMessage: "Provider finish_reason: content_filter" },
    { errorMessage: "This request triggered restrictions on x and was blocked under Anthropic's Usage Policy." },
  ])
    expect([yes, refused(answer(yes))]).toEqual([yes, true]);
  for (const no of [
    { errorMessage: "connect ECONNREFUSED 127.0.0.1" },
    { errorMessage: "429 rate limit" },
    { rawStopReason: "max_output_tokens" },
    { stopReason: "stop", stopDetails: { type: "refusal" } },
    { stopReason: "aborted", rawStopReason: "refusal" },
    { role: "toolResult", errorMessage: "The model refused to complete the request" },
  ])
    expect([no, refused(answer(no))]).toEqual([no, false]);
  expect(refused(undefined)).toBe(false);
});

test("neither the goal nor the todo list repeats a refused request; the next answer sets them going again", async () => {
  for (const open of ["goal", "todo"]) {
    fake?.dispose();
    fake = createFake(waiting, todo, goal);
    if (open === "goal") fake.shared.service<GoalService>("goal").set("ship it");
    else fake.shared.service<TodoService>("todo").init([{ phase: "x", items: ["build"] }]);
    const settle = async (more: object) => {
      await fake.fire("agent_end", { messages: [answer({ stopReason: "stop" }), answer(more), { role: "toolResult", content: [] }] });
      await fake.fire("agent_settled", { aborted: false });
      return fake.sent.length;
    };
    expect([open, await settle({ rawStopReason: "refusal" })]).toEqual([open, 0]);
    expect([open, await settle({ errorMessage: "502 bad gateway" })]).toEqual([open, 1]);
    expect([open, await settle({ stopReason: "stop" })]).toEqual([open, 2]);
  }
});
