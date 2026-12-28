import { expect, test } from "bun:test";
import {
  atomicPlan,
  parsePlan,
  renderPlan,
  slugOf,
} from "../../src/flow/plan.ts";
import { mkdtempSync, symlinkSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, plan } from "./support.ts";
test("plans require front matter and all three nonempty fixed sections", () => {
  expect(parsePlan(renderPlan(plan)).plan).toEqual(plan);
  for (const heading of ["Goal", "Steps", "Verification"])
    expect(
      parsePlan(renderPlan(plan).replace(`## ${heading}`, `## Other`)).missing,
    ).toContain(heading);
  expect(parsePlan("## Goal\nhello").missing).toContain("Steps");
  for (const slug of ["../bad", "a/b", "A", "", "a\\b"])
    expect(() => slugOf(slug)).toThrow();
});
test("plan writer refuses path names and project directory symlinks before writes", () => {
  const { fake } = fixture();
  const outside = mkdtempSync(join(tmpdir(), "numaru-outside-"));
  try {
    expect(() => atomicPlan(fake.home, "../outside.md", "bad")).toThrow();
    symlinkSync(outside, join(fake.home, ".numaru"));
    expect(() => atomicPlan(fake.home, "example.md", "bad")).toThrow();
    expect(existsSync(join(outside, "plans"))).toBe(false);
  } finally {
    fake.dispose();
    rmSync(outside, { recursive: true, force: true });
  }
});
test("work refuses missing and invalid plans with missing section names", async () => {
  const { fake, save } = fixture();
  try {
    await fake.run("work", "missing");
    expect(fake.sent).toHaveLength(0);
    save({ steps: [] });
    await fake.run("work", "example");
    expect(fake.notes.at(-1)?.message).toContain("Steps");
    expect(fake.sent).toHaveLength(0);
  } finally {
    fake.dispose();
  }
});
