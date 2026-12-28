import { expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { instructions } from "../src/instructions/index.ts";
import { skills } from "../src/skills/index.ts";
import { trustedWorkspace } from "../src/shared.ts";
import { fixture, dispose, pids } from "./codetools/support.ts";
import { createFake } from "./support/fake-api.ts";

test("a removed workspace is untrusted and reports one warning across both hooks", async () => {
  const fake = createFake(skills, instructions);
  try {
    fake.api.settings.set({ trustedWorkspaces: [fake.home] });
    const stored = fake.api.settings.get();
    fake.api.settings.get = () => stored;
    rmSync(fake.home, { recursive: true });
    for (let i = 0; i < 2; i++) {
      await fake.fire("resources_discover", { cwd: fake.home, reason: "startup" });
      await fake.systemPrompt();
      expect(trustedWorkspace(fake.api, fake.home)).toBe(false);
    }
    expect(fake.notes).toHaveLength(1);
    expect(fake.notes[0]?.message).toContain(fake.home);
    expect(fake.notes[0]?.message).toContain("ENOENT");
  } finally {
    fake.dispose();
  }
});

test("a link is refused with one actionable warning and no settings write", async () => {
  const fake = createFake(instructions);
  const other = createFake();
  try {
    const alias = join(other.home, "alias");
    symlinkSync(fake.home, alias, "dir");
    const rules = join(fake.home, ".numaru", "rules");
    mkdirSync(rules, { recursive: true });
    writeFileSync(join(rules, "local.md"), "RULE_INSIDE");
    fake.api.settings.set({ trustedWorkspaces: [alias] });
    const saved = fake.api.settings.set;
    let writes = 0;
    fake.api.settings.set = (patch) => { writes++; saved(patch); };
    expect(await fake.systemPrompt()).not.toContain("RULE_INSIDE");
    expect(trustedWorkspace(fake.api, fake.home)).toBe(false);
    expect(trustedWorkspace(fake.api, alias)).toBe(false);
    expect(writes).toBe(0);
    expect(fake.api.settings.get().trustedWorkspaces).toEqual([alias]);
    expect(fake.notes).toHaveLength(1);
    expect(fake.notes[0]?.message).toContain(alias);
    expect(fake.notes[0]?.message).toContain(fake.home);
    expect(fake.notes[0]?.message).toContain("실제 경로");
    fake.api.settings.set({ trustedWorkspaces: [fake.home] });
    expect(await fake.systemPrompt()).toContain("RULE_INSIDE");
    expect(trustedWorkspace(fake.api, alias)).toBe(true);
    expect(trustedWorkspace(fake.api, rules)).toBe(false);
    unlinkSync(alias);
    symlinkSync(other.home, alias, "dir");
    expect(trustedWorkspace(fake.api, alias)).toBe(false);
    expect(trustedWorkspace(fake.api, other.home)).toBe(false);
    fake.api.settings.set({ trustedWorkspaces: [] });
    expect(await fake.systemPrompt()).not.toContain("RULE_INSIDE");
  } finally {
    other.dispose();
    fake.dispose();
  }
});

test("a registered real directory replaced by a link grants no access", () => {
  const fake = createFake();
  try {
    const a = join(fake.home, "a"), b = join(fake.home, "b");
    const x = join(fake.home, "x");
    mkdirSync(a);
    mkdirSync(b);
    symlinkSync(a, x, "dir");
    fake.api.settings.set({ trustedWorkspaces: [a] });
    expect(trustedWorkspace(fake.api, x)).toBe(true);
    renameSync(a, join(fake.home, "moved"));
    symlinkSync(b, a, "dir");
    expect(trustedWorkspace(fake.api, b)).toBe(false);
    expect(trustedWorkspace(fake.api, x)).toBe(false);
    expect(fake.api.settings.get().trustedWorkspaces).toEqual([a]);
  } finally { fake.dispose(); }
});

test("interleaved trust lookups cannot overwrite a grant or follow a retargeted link", () => {
  const fake = createFake();
  try {
    const { api, home } = fake;
    const a = join(home, "a"), b = join(home, "b"), c = join(home, "c");
    for (const dir of [a, b, c]) mkdirSync(dir);
    const x = join(home, "x"), y = join(home, "y");
    symlinkSync(a, x, "dir");
    symlinkSync(b, y, "dir");
    api.settings.set({ trustedWorkspaces: [x, y] });
    const get = api.settings.get;
    let second: boolean | undefined;
    api.settings.get = () => {
      const snapshot = get();
      api.settings.get = get;
      second = trustedWorkspace(api, b);
      return snapshot;
    };
    const first = trustedWorkspace(api, a);
    unlinkSync(y);
    symlinkSync(c, y, "dir");
    expect([first, second, trustedWorkspace(api, c)]).toEqual([false, false, false]);
    expect(get().trustedWorkspaces).toEqual([x, y]);
  } finally { fake.dispose(); }
});

test("a relative path does not grant trust or trigger link guidance", () => {
  const fake = createFake();
  try {
    fake.api.settings.set({ trustedWorkspaces: [".", join(fake.home, "missing")] });
    expect(trustedWorkspace(fake.api, process.cwd())).toBe(false);
    expect(fake.notes).toHaveLength(0);
  } finally { fake.dispose(); }
});

test("a duplicate alias cannot transfer trust or authorize an outside file", async () => {
  const fake = fixture();
  const other = createFake();
  try {
    const alias = join(other.home, "alias");
    symlinkSync(fake.home, alias, "dir");
    fake.api.settings.set({ trustedWorkspaces: [fake.home, alias] });
    expect(trustedWorkspace(fake.api, fake.home)).toBe(true);
    unlinkSync(alias);
    symlinkSync(other.home, alias, "dir");
    expect(trustedWorkspace(fake.api, alias)).toBe(false);
    const outside = join(other.home, "outside.ts");
    writeFileSync(outside, "export {};");
    symlinkSync(outside, join(fake.home, "escape.ts"));
    const result = await fake.call("code_diagnostics", { path: "escape.ts" });
    expect(result.isError).toBe(true);
    expect(pids(fake)).toHaveLength(0);
  } finally {
    await dispose(fake);
    other.dispose();
  }
});
