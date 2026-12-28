import { createFake } from "../support/fake-api.ts";
import { flow } from "../../src/flow/index.ts";
import { atomicPlan, renderPlan, type Plan } from "../../src/flow/plan.ts";
import type {
  DelegateService,
  TaskRequest,
  TodoService,
} from "../../src/services.ts";
export const plan: Plan = {
  title: "Example",
  status: "draft",
  created: "2026-01-01",
  goal: "Deliver a file",
  steps: ["File exists", "Check succeeds"],
  verification: ["File exists: inspect file", "Tests pass: run tests"],
};
export function fixture(replies: string[] = []) {
  const fake = createFake(flow);
  const calls: TaskRequest[] = [];
  const phases: { phase: string; items: readonly string[] }[] = [];
  fake.shared.provide<DelegateService>("delegate", {
    async run(requests) {
      calls.push(...requests);
      return requests.map((request, index) => ({
        id: String(index),
        title: request.title ?? "",
        state: "completed",
        text: replies.shift() ?? "APPROVE",
        error: undefined,
        requested: undefined,
        answered: undefined,
        fallback: false,
        attempts: [],
        worktree: undefined,
      }));
    },
    start: () => "",
    status: () => undefined,
    cancel: () => false,
    send: () => false,
    pending: () => 0,
    agent: () => undefined,
    agentNames: () => [],
  });
  fake.shared.provide<TodoService>("todo", {
    init(values) {
      phases.push(...values);
      return [];
    },
    list: () => [],
    open: () => [],
    append: () => [],
    set() {
      throw new Error("unused");
    },
  });
  const save = (patch: Partial<Plan> = {}) =>
    atomicPlan(fake.home, "example.md", renderPlan({ ...plan, ...patch }));
  return { fake, calls, phases, save };
}
