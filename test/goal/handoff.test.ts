import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { goal } from "../../src/goal/index.ts";
import { todo } from "../../src/todo/index.ts";
import { waiting } from "../../src/core/waiting.ts";
import { createFake } from "../support/fake-api.ts";

test("handoff writes private goal, open work, watches, git status, and exact resume command", async () => {
  const f = createFake(waiting, todo, goal);
  try {
    await f.call("goal_set", { objective: "Finish release" });
    await f.call("todo", { op: "append", items: ["Check", "Done"] });
    await f.call("todo", { op: "done", item: "Done" });
    f.api.watch.file({
      title: "Watch artifact",
      path: join(f.home, "artifact"),
      event: "create",
    });
    await f.run("handoff");
    const dir = join(f.home, ".numaru/handoff");
    const file = join(dir, readdirSync(dir)[0]!);
    const body = readFileSync(file, "utf8");
    for (const value of [
      "Finish release",
      "active",
      "t1: Check",
      "Watch artifact",
      "nmr --session session-1",
      "Changed files",
    ])
      expect(body).toContain(value);
    expect(body).not.toContain("t2: Done");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  } finally {
    f.dispose();
  }
});
