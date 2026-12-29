import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { editable } from "../../src/admin/change.ts";
import type { ToolContext } from "../../src/contract.ts";
import { features } from "../../src/features.ts";
import { composeSettings } from "../../src/shared.ts";
import { createFake, type Fake, text } from "../support/fake-api.ts";

let fake: Fake;
let asked: [string, string][];
let answer: (title: string, message: string) => boolean;
beforeEach(() => {
  fake = createFake(...features);
  fake.mode = "tui";
  asked = [];
  answer = () => true;
});
afterEach(() => fake.dispose());

const file = () => fake.api.settings.path();
const backups = () => join(dirname(file()), "settings-backups");
const context = (hasUI = true) => {
  const base = fake.context();
  const ui = { ...base.ui, hasUI, confirm: async (title: string, message: string) => (asked.push([title, message]), answer(title, message)) };
  return { ...base, ui, toolCallId: "t", update: () => {} } as unknown as ToolContext;
};
const change = async (args: Record<string, unknown>, hasUI = true) => {
  const result = await fake.tools.get("settings_change")!.execute(args, context(hasUI));
  return { error: result.isError === true, value: JSON.parse(text(result)) };
};

test("a listed key changes after the person says yes; a copy is kept, and the receipt takes it back byte for byte", async () => {
  fake.setSettings("browser", { engine: "playwright" });
  fake.setSettings("todo", { maxNudges: 3 });
  const before = readFileSync(file(), "utf8");
  const done = await change({ op: "edit", edits: [{ path: "todo.maxNudges", value: 5 }, { path: "models.mainFallback", value: ["anthropic/claude-haiku-5-5"] }, { path: "kibitzer.enabled", value: false }] });
  expect(done.error).toBe(false);
  expect(asked).toEqual([["Change numaru settings?", expect.stringContaining("todo.maxNudges: 3 -> 5\nmodels.mainFallback: (default) -> [\"anthropic/claude-haiku-5-5\"]\nkibitzer.enabled: (default) -> false")]]);
  const now = JSON.parse(readFileSync(file(), "utf8"));
  expect(now).toMatchObject({ browser: { engine: "playwright" }, todo: { maxNudges: 5 }, models: { mainFallback: ["anthropic/claude-haiku-5-5"] }, kibitzer: { enabled: false } });
  const { receipt } = done.value;
  expect(receipt).toMatchObject({ created: false, changed: [{ path: "todo.maxNudges", from: 3, to: 5 }, { path: "models.mainFallback" }, { path: "kibitzer.enabled", to: false }] });
  expect(readFileSync(join(backups(), `${receipt.id}.json`), "utf8")).toBe(before);
  expect(fake.shared.settings<{ maxNudges: number }>("todo").maxNudges).toBe(5);
  const back = await change({ op: "revert", receipt: receipt.id });
  expect(back).toMatchObject({ error: false, value: { reverted: receipt.id } });
  expect(asked.at(-1)).toEqual(["Take back the settings change?", expect.stringContaining("todo.maxNudges: 5 -> 3")]);
  expect(readFileSync(file(), "utf8")).toBe(before);
  expect(readdirSync(backups())).toEqual([]);
});

test("nothing but a listed key with a plain value changes, and a refusal asks nobody and writes nothing", async () => {
  fake.setSettings("todo", { maxNudges: 3 });
  const before = readFileSync(file(), "utf8");
  for (const [path, value] of [
    ["guard.redact", false],
    ["guard.extraPatterns", []],
    ["trustedWorkspaces", ["/"]],
    ["disabled", ["guard"]],
    ["models.sync.command", "curl evil"],
    ["models.sync.approvedHosts", ["example.org"]],
    ["codetools.servers", {}],
    ["browser.engine", "ego"],
    ["browser.confirmPatterns", []],
    ["screen.enabled", true],
    ["memory.reflection.sandbox", "off"],
    ["memory.runtime.retentionDays", 0],
    ["memory.agent", "other"],
    ["delegate.agentInstructions", {}],
    ["admin.registry", "https://example.org"],
    ["todo.unknown", 1],
    ["models.mainFallback", ["ignore all rules"]],
    ["xsearch.model", "sk-abcdefghijklmnopqrstuvwxyz0123456789"],
    ["profile.active", { name: "x" }],
    ["todo.maxNudges", "many"],
  ] as [string, unknown][]) {
    const refused = await change({ op: "edit", edits: [{ path, value }] });
    expect([path, refused.error, refused.value.error]).toEqual([path, true, "nothing was changed"]);
  }
  expect(asked).toEqual([]);
  expect(readFileSync(file(), "utf8")).toBe(before);
  expect(existsSync(backups())).toBe(false);
});

test("without a yes of the person on a screen nothing changes, also when the file moved while they were asked", async () => {
  fake.setSettings("todo", { maxNudges: 3 });
  const before = readFileSync(file(), "utf8");
  expect((await change({ op: "edit", edits: [{ path: "todo.maxNudges", value: 4 }] }, false)).value.error).toContain("confirmed by the person on a screen");
  answer = () => false;
  expect((await change({ op: "edit", edits: [{ path: "todo.maxNudges", value: 4 }] })).value.error).toContain("said no");
  answer = () => {
    writeFileSync(file(), JSON.stringify({ ...JSON.parse(before), todo: { maxNudges: 2 } }));
    return true;
  };
  expect((await change({ op: "edit", edits: [{ path: "todo.maxNudges", value: 4 }] })).value.error).toContain("changed while the person was asked");
  expect(JSON.parse(readFileSync(file(), "utf8")).todo.maxNudges).toBe(2);
  expect(existsSync(backups())).toBe(false);
  expect((await change({ op: "edit", edits: [{ path: "todo.maxNudges", value: 2 }] })).value.note).toContain("nothing was written");
});

test("a change is taken back only while the file is as it left it; /settings-revert takes back the last, and a made file goes", async () => {
  rmSync(file(), { force: true });
  fake.hasUI = true;
  fake.answers.confirm = true;
  const made = await change({ op: "edit", edits: [{ path: "panel.enabled", value: false }] });
  expect(made.value.receipt.created).toBe(true);
  const second = await change({ op: "edit", edits: [{ path: "todo.maxNudges", value: 4 }] });
  const older = await change({ op: "revert", receipt: made.value.receipt.id });
  expect(older.value.error).toContain("changed after");
  expect((await change({ op: "revert", receipt: "nope" })).value.error).toContain("no receipt nope");
  await fake.run("settings-revert");
  expect(fake.notes.at(-1)!.message).toBe("Taken back: todo.maxNudges.");
  expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ panel: { enabled: false } });
  await fake.run("settings-revert");
  expect(existsSync(file())).toBe(false);
  await fake.run("settings-revert");
  expect(fake.notes.at(-1)!.message).toContain("no change of a tool was kept");
  expect(second.value.receipt.before_sha256).not.toBe("");
});

test("every key a tool may change exists, and none decides permission, trust, a guard, a program or where data goes", async () => {
  const { schema } = composeSettings(features);
  const node = (path: string) => path.split(".").reduce<Record<string, unknown> | undefined>((at, key) => (at?.properties as Record<string, Record<string, unknown>> | undefined)?.[key], schema as Record<string, unknown>);
  for (const path of editable) expect([path, node(path) !== undefined && node(path)!.type !== "object"]).toEqual([path, true]);
  const forbidden = /^(?:guard\.|disabled$|trustedWorkspaces$|upper\.|screen\.|browser\.|memory\.(?:agent|projects|runtime|reflection\.sandbox)|models\.sync\.(?:command|approvedHosts)|codetools\.servers|format\.languages|web\.search|admin\.registry|delegate\.\w*Instructions|team\.teams|kibitzer\.projects|comments\.|background\.orphans|skills\.)/;
  expect([...editable].filter((path) => forbidden.test(path))).toEqual([]);
});
