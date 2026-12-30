// The threads skill tells the codes, states and limits of the thread tools; it must name the ones the code has.
import { expect, test } from "bun:test";
import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { waiting } from "../../src/core/waiting.ts";
import { skills } from "../../src/skills/index.ts";
import { thread } from "../../src/thread/index.ts";
import { createFake } from "../support/fake-api.ts";
import { states } from "../../src/thread/gateway.ts";
import * as limits from "../../src/thread/limits.ts";

const text = readFileSync(fileURLToPath(new URL("../../skills/threads/SKILL.md", import.meta.url)), "utf8");
const errors = readFileSync(fileURLToPath(new URL("../../src/thread/errors.ts", import.meta.url)), "utf8");

test("every code in the table of refusals is one the thread tools answer", () => {
  const known = new Set([...errors.matchAll(/^\s+\| "([a-z_]+)"/gm)].map(([, code]) => code));
  const table = text.slice(text.indexOf("## Refusals and what to do"), text.indexOf("## Limits\n"));
  const named = [...table.matchAll(/^\| (`[a-z_]+`(?:, `[a-z_]+`)*) \|/gm)].flatMap(([, codes]) => [...codes!.matchAll(/`([a-z_]+)`/g)].map(([, code]) => code));
  expect(named.length).toBeGreaterThan(10);
  for (const code of named) expect(known.has(code) ? code : `${code} is no code`).toBe(code!);
});

test("the states and limits it names are those of the code", () => {
  for (const state of states) expect(text).toContain(`\`${state}\``);
  expect(text).toContain(`| ${limits.bucketSize}, then one more every ${limits.bucketRefillMs / 1000} s |`);
  expect(text).toContain(`| ${limits.backlogMessages} and ${limits.backlogBytes / 1024 / 1024} MiB; steering apart ${limits.steerMessages} and ${limits.steerBytes / 1024} KiB |`);
  expect(text).toContain(`| ${limits.toolMessageBytes / 1024} KB |`);
  expect(text).toContain(`(at most ${limits.waitMostMs})`);
});

test("a round ends in one outcome per target, retries only the refused, and clears what it opened", () => {
  const report = text.slice(text.indexOf("## 4. Report one line per target"), text.indexOf("## 5."));
  for (const outcome of ["fulfilled", "rejected <code>", "skipped"]) expect(report).toContain(`): ${outcome} - `);
  expect(report).toContain("retry only the rejected targets");
  expect(report).toContain("Never send the whole round again.");
  const table = text.slice(text.indexOf("## Refusals and what to do"), text.indexOf("## Limits\n"));
  expect(table).toMatch(/^\| `internal_error` \|.*thread_create.*\| List again.*never .*twice/im);
  expect(text.slice(text.indexOf("## 5. Leave nothing behind"))).toContain("then list again");
});

test("/threads with a request works by the skill", async () => {
  const fake = createFake(waiting, skills, thread);
  try {
    cpSync(fileURLToPath(new URL("../../skills/threads", import.meta.url)), join(fake.home, "skills", "threads"), { recursive: true });
    await fake.run("threads", "ask both reviewers for their verdict");
    const [sent] = fake.sent;
    expect(sent!.text).toContain("## 1. List once");
    expect(sent!.text).toEndWith('"ask both reviewers for their verdict"');
  } finally {
    fake.dispose();
  }
});
