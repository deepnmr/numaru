import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
import { Permissions } from "../../src/screen/policy.ts";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
test("external edits cannot opt a running session into another app", async () => {
  const a = rig();
  a.fake.hasUI = false;
  const dir = join(a.fake.shared.configRoot(), "screen");
  mkdirSync(dir, { recursive: true, mode: 448 });
  writeFileSync(join(dir, "app-consent.json"), JSON.stringify([a.b.app.key]), {
    mode: 384,
  });
  expect(await a.tree()).toContain("ConsentRequired");
  expect(a.b.events).not.toContain("tree");
});
test("one contextual dialog, explicit process lifetime and no headless opt-in", async () => {
  for (const choice of [
    "this session only",
    "allow until nmr exits",
    "refuse",
  ]) {
    const a = rig();
    const seen: string[] = [];
    a.fake.answers.select = (title, options) => {
      expect(options).toEqual([
        "this session only",
        "allow until nmr exits",
        "refuse",
      ]);
      seen.push(title);
      return choice;
    };
    const result = await a.tree();
    if (choice === "refuse") expect(result).toContain("ConsentRequired");
    else await a.tree();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/tree.*Notes/);
    expect(seen[0]).toContain("No grants are saved to disk.");
    const root = a.fake.shared.configRoot();
    const path = join(root, "screen", "app-consent.json");
    expect(existsSync(path)).toBe(false);
    a.fake.hasUI = false;
    const allow = new Permissions(root).allow(
      a.b.app,
      "tree",
      a.context.ui,
      new AbortController().signal,
    );
    if (choice === "allow until nmr exits") {
      await allow;
    } else await expect(allow).rejects.toThrow("ConsentRequired");
    expect(await a.call("tree", { win: "w", alwaysAllow: true })).toContain(
      "Invalid",
    );
  }
});
test("process grants survive session reset but stay within their config root and app", async () => {
  const a = rig();
  const root = a.fake.shared.configRoot();
  const permissions = new Permissions(root);
  a.fake.answers.select = () => "allow until nmr exits";
  const signal = new AbortController().signal;
  await permissions.allow(a.b.app, "tree", a.context.ui, signal);
  permissions.reset();
  a.fake.hasUI = false;
  await permissions.allow(a.b.app, "tree", a.context.ui, signal);
  await new Permissions(join(root, ".")).allow(
    a.b.app,
    "tree",
    a.context.ui,
    signal,
  );
  await expect(
    new Permissions(join(root, "other")).allow(
      a.b.app,
      "tree",
      a.context.ui,
      signal,
    ),
  ).rejects.toThrow("ConsentRequired");
  await expect(
    permissions.allow(
      { key: "mac:apple:other", name: "Other" },
      "tree",
      a.context.ui,
      signal,
    ),
  ).rejects.toThrow("ConsentRequired");
  await expect(
    permissions.allow(
      { key: "mac:apple:com.apple.terminal", name: "Terminal" },
      "tree",
      a.context.ui,
      signal,
    ),
  ).rejects.toThrow("PolicyBlocked");
});
test("session grants need UI and reset without becoming process grants", async () => {
  const a = rig();
  const root = a.fake.shared.configRoot();
  const permissions = new Permissions(root);
  const signal = new AbortController().signal;
  await permissions.allow(a.b.app, "tree", a.context.ui, signal);
  a.fake.hasUI = false;
  await expect(
    permissions.allow(a.b.app, "tree", a.context.ui, signal),
  ).rejects.toThrow("ConsentRequired");
  a.fake.hasUI = true;
  a.fake.answers.select = () => "refuse";
  await permissions.allow(a.b.app, "tree", a.context.ui, signal);
  await expect(
    new Permissions(root).allow(a.b.app, "tree", a.context.ui, signal),
  ).rejects.toThrow("ConsentRequired");
  permissions.reset();
  await expect(
    permissions.allow(a.b.app, "tree", a.context.ui, signal),
  ).rejects.toThrow("ConsentRequired");
});
test("legacy disk grants are ignored and never rewritten", async () => {
  const a = rig();
  const root = a.fake.shared.configRoot();
  const dir = join(root, "screen");
  const path = join(dir, "app-consent.json");
  mkdirSync(dir, { recursive: true });
  const legacy = JSON.stringify({ keys: [a.b.app.key], signature: "legacy" });
  writeFileSync(path, legacy);
  const permissions = new Permissions(root);
  a.fake.hasUI = false;
  await expect(
    permissions.allow(
      a.b.app,
      "tree",
      a.context.ui,
      new AbortController().signal,
    ),
  ).rejects.toThrow("ConsentRequired");
  a.fake.hasUI = true;
  a.fake.answers.select = () => "allow until nmr exits";
  await permissions.allow(
    a.b.app,
    "tree",
    a.context.ui,
    new AbortController().signal,
  );
  expect(readFileSync(path, "utf8")).toBe(legacy);
});
test("aborted selection never grants process permission", async () => {
  const a = rig();
  const controller = new AbortController();
  a.fake.answers.select = () => {
    controller.abort();
    return "allow until nmr exits";
  };
  const permissions = new Permissions(a.fake.shared.configRoot());
  await expect(
    permissions.allow(a.b.app, "tree", a.context.ui, controller.signal),
  ).rejects.toThrow();
  a.fake.hasUI = false;
  await expect(
    permissions.allow(
      a.b.app,
      "tree",
      a.context.ui,
      new AbortController().signal,
    ),
  ).rejects.toThrow("ConsentRequired");
});
test("a new process cannot inherit an app grant", async () => {
  const a = rig();
  const root = a.fake.shared.configRoot();
  const policy = pathToFileURL(
    join(import.meta.dir, "../../src/screen/policy.ts"),
  ).href;
  const source = `import { Permissions } from ${JSON.stringify(policy)};
    const root = ${JSON.stringify(root)};
    const app = ${JSON.stringify(a.b.app)};
    const signal = new AbortController().signal;
    if (process.argv[1] === "grant") {
      await new Permissions(root).allow(app, "tree", {hasUI:true, select:async()=>"allow until nmr exits"}, signal);
      await new Permissions(root).allow(app, "tree", {hasUI:false}, signal);
      console.log("granted in process");
    } else {
      try { await new Permissions(root).allow(app, "tree", {hasUI:false}, signal); process.exitCode = 1; }
      catch (error) { if (error.message !== "ConsentRequired") throw error; console.log("fresh process requires consent"); }
    }`;
  for (const [mode, expected] of [
    ["grant", "granted in process"],
    ["fresh", "fresh process requires consent"],
  ]) {
    const child = Bun.spawn(
      ["node", "--input-type=module", "-e", source, mode!],
      { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(stderr).toBe("");
      expect(code).toBe(0);
      expect(stdout.trim()).toBe(expected!);
    } finally {
      child.kill();
      await child.exited;
    }
  }
  expect(existsSync(join(root, "screen", "app-consent.json"))).toBe(false);
});
