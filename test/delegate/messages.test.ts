import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { models } from "../../src/models/index.ts";
import { helperSilence } from "../../src/delegate/index.ts";
import type { DelegateService } from "../../src/services.ts";
import { text } from "../support/fake-api.ts";
import { fixture, gate } from "./support.ts";

test("a message to a task that waits for a place reaches it when it starts, in order", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.setSettings("delegate", { maxConcurrent: 1 });
    fake.childScript = (options) => {
      if (options.prompt === "first") {
        started.resolve();
        return done.promise;
      }
      return "second done";
    };
    const service = fake.shared.service<DelegateService>("delegate");
    service.start({ prompt: "first" });
    const second = service.start({ prompt: "second" });
    await started.promise;
    expect(fake.children).toHaveLength(1);
    const kept = await fake.call("task_send", { id: second, text: "one" });
    expect([kept.isError, text(kept)]).toEqual([undefined, expect.stringContaining("gets it when it starts")]);
    await fake.call("task_send", { id: second, text: "two" });
    done.resolve("first done");
    await fake.jobs[1]?.job.result();
    expect(fake.children[1]?.steered).toEqual(["one", "two"]);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("a message to a finished task says what to do instead", async () => {
  const fake = fixture();
  try {
    const [outcome] = JSON.parse(text(await fake.call("task", { tasks: [{ prompt: "work" }] })));
    const answer = await fake.call("task_send", { id: outcome.id, text: "more" });
    expect(answer.isError).toBe(true);
    expect(text(answer)).toContain("task_output");
    expect(answer.details).toMatchObject({ code: "task_not_running", state: "completed" });
  } finally {
    fake.dispose();
  }
});

test("a title is one line of at most 80 characters", async () => {
  const fake = fixture();
  try {
    const service = fake.shared.service<DelegateService>("delegate");
    await service.run([{ prompt: "p", title: "x".repeat(120) }, { prompt: `first line\n${"y".repeat(200)}` }]);
    const titles = fake.children.map((child) => child.options.title ?? "");
    expect(titles[0]).toHaveLength(80);
    expect(titles[0]).toEndWith("…");
    expect(titles[1]).toBe("first line");
  } finally {
    fake.dispose();
  }
});

test("an agent's instructions get the text set for it, from the setting or a project file", async () => {
  const fake = fixture();
  try {
    fake.setSettings("delegate", { agentInstructions: { worker: "WORKER EXTRA", explore: "file://notes/explore.md" } });
    mkdirSync(join(fake.home, "notes"));
    writeFileSync(join(fake.home, "notes", "explore.md"), "EXPLORE EXTRA\n");
    await fake.call("task", { tasks: [{ prompt: "a" }, { prompt: "b", agent: "explore" }, { prompt: "c", agent: "plan" }] });
    const [worker, explore, plan] = fake.children.map((child) => child.options.instructions ?? "");
    expect(worker).toContain("WORKER EXTRA");
    expect(explore).toContain("EXPLORE EXTRA");
    expect(plan).not.toContain("EXTRA");
    fake.mode = "tui";
    fake.setSettings("delegate", { agentInstructions: { worker: "file:///etc/hostname" } });
    const [outcome] = JSON.parse(text(await fake.call("task", { tasks: [{ prompt: "d" }] })));
    expect(outcome.state).toBe("completed");
    expect(fake.children.at(-1)?.options.instructions).not.toContain("hostname");
    expect(fake.notes.some(({ message }) => message.includes("delegate.agentInstructions.worker is left out"))).toBe(true);
  } finally {
    fake.dispose();
  }
});

test("the delegation guide says what each category is for and how to choose", async () => {
  const fake = fixture(models);
  try {
    fake.setSettings("models", { descriptions: { deep: "OWN DEEP TEXT" } });
    const prompt = await fake.systemPrompt();
    expect(prompt).toContain("quick: model category, for a small change whose way is clear");
    expect(prompt).toContain("deep: model category, for OWN DEEP TEXT");
    expect(prompt).toContain("When unsure, take default.");
  } finally {
    fake.dispose();
  }
});

test("the session hears of a helper that has shown no sign of work for long", async () => {
  const kept = { ...helperSilence };
  Object.assign(helperSilence, { ms: 40, everyMs: 10 });
  const fake = fixture(),
    done = gate<string>();
  try {
    fake.childScript = () => done.promise;
    fake.shared.service<DelegateService>("delegate").start({ prompt: "slow" });
    const notices = () => fake.sent.filter((item) => item.type === "task-notice").map((item) => item.text);
    await new Promise((wait) => setTimeout(wait, 20));
    expect(notices()).toEqual([]);
    await new Promise((wait) => setTimeout(wait, 100));
    expect(notices()).toEqual([expect.stringContaining('"slow"')]);
  } finally {
    Object.assign(helperSilence, kept);
    done.resolve("");
    fake.dispose();
  }
});
