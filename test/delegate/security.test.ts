import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, initRepo } from "./support.ts";

test("project agents require explicit workspace trust", async () => {
  const fake = fixture();
  try {
    const dir = join(fake.home, ".numaru", "agents");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "local.md"),
      "---\nname: local\ndescription: Local helper\ncategory: default\ntools: [read]\nreadOnly: true\n---\nReport facts.",
    );
    const result = await fake.call("task", {
      tasks: [{ prompt: "hello", agent: "local" }],
    });
    expect(result.isError).toBe(true);
    expect(fake.children).toHaveLength(0);
    fake.api.settings.set({ trustedWorkspaces: [fake.home] });
    expect(
      (
        await fake.call("task", {
          tasks: [{ prompt: "hello", agent: "local" }],
        })
      ).isError,
    ).not.toBe(true);
    expect(fake.children).toHaveLength(1);
  } finally {
    fake.dispose();
  }
});

test("headless task merge requires explicit user launch approval", async () => {
  const fake = fixture();
  const state = mkdtempSync(join(tmpdir(), "numaru-merge-approval-"));
  try {
    initRepo(fake.home);
    fake.shared.configRoot = () => state;
    fake.childScript = (options) => {
      writeFileSync(join(options.cwd!, "approved.txt"), "reviewed\n");
      return "done";
    };
    const result = await fake.call("task", {
      tasks: [{ prompt: "work", isolated: true }],
    });
    const [outcome] = result.details as { id: string }[];
    expect(
      (await fake.call("task_merge", { id: outcome!.id, mode: "patch" }))
        .isError,
    ).toBe(true);
    expect(existsSync(join(fake.home, "approved.txt"))).toBe(false);
    fake.flags.set("approve-task-merge", true);
    expect(
      (await fake.call("task_merge", { id: outcome!.id, mode: "patch" }))
        .isError,
    ).not.toBe(true);
    expect(existsSync(join(fake.home, "approved.txt"))).toBe(true);
  } finally {
    fake.dispose();
    rmSync(state, { recursive: true, force: true });
  }
});
