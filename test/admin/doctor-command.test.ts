import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderChecks } from "../../src/admin/doctor.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { admin } from "../../src/admin/index.ts";
import { createFake } from "../support/fake-api.ts";
test("session doctor renders the shared diagnostic categories", async () => {
  const fake = createFake(admin);
  try {
    await fake.run("doctor");
    const output = fake.notes.at(-1)?.message ?? "";
    for (const name of [
      "engine",
      "layers",
      "features",
      "models",
      "opencodex",
      "language-servers",
      "ast-grep",
      "mcp",
      "settings",
      "permissions",
      "memory",
    ])
      expect(output).toContain(`${name}:`);
  } finally {
    fake.dispose();
  }
});

/** `main` of the admin program in a process of its own, as nmr runs it, with the source files that were loaded for it. */
function runAdmin(args: string[], settings: string, agent = ".numaru/agent") {
  const dir = mkdtempSync(join(tmpdir(), "numaru-admin-"));
  try {
    const root = join(dir, ".numaru");
    writePrivateFile(join(dir, agent, "layer-data", "numaru", "settings.json"), settings);
    writePrivateFile(join(dir, agent, "settings.json"), "[]");
    const code = `
      import { registerHooks } from "node:module";
      const loaded = [];
      registerHooks({ load: (url, context, next) => (loaded.push(url), next(url, context)) });
      const { main } = await import(${JSON.stringify(new URL("../../src/admin/cli.ts", import.meta.url).href)});
      process.on("exit", () => process.stderr.write("\\nLOADED " + JSON.stringify(loaded)));
      await main(${JSON.stringify(args)}, ${JSON.stringify(root)});`;
    const env = { ...process.env, HOME: dir, MITDOL_CODING_AGENT_DIR: join(dir, agent) };
    const done = spawnSync("node", ["--input-type=module", "-e", code], { encoding: "utf8", env, cwd: dir });
    const [err, loaded] = done.stderr.split("\nLOADED ");
    return { code: done.status, out: done.stdout, err: err!, loaded: (JSON.parse(loaded ?? "[]") as string[]).map((url) => url.split("/src/").at(-1)!) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const forged = "a\nOK forged: fine\u001b[31m";

test("a finding stays on one line: what a terminal would obey is shown as its code", () => {
  const message = "a\nb\tc\u001b[31m\u009b\u202e\u200b\u2028\u2029\ud800\u{e0001} é 한 😀 \\";
  expect(renderChecks([{ name: "mcp", status: "OK", message }, { name: "next", status: "WARN", message: "plain" }])).toBe(
    String.raw`OK mcp: a\u000ab\u0009c\u001b[31m\u009b\u202e\u200b\u2028\u2029\ud800\u{e0001} é 한 😀 \ `.trimEnd() + "\nWARN next: plain",
  );
});

test("nmr doctor cannot be made to print a line of its own by a settings key; --json keeps the key as it is", () => {
  const settings = JSON.stringify({ [forged]: true });
  const shown = runAdmin(["doctor"], settings);
  expect(shown.err).toBe("");
  expect(shown.out).toContain(String.raw`a\u000aOK forged: fine\u001b[31m`);
  expect(shown.out).not.toContain("\u001b");
  expect(shown.out.split("\n").some((line) => line.startsWith("OK forged"))).toBe(false);
  const { checks } = JSON.parse(runAdmin(["doctor", "--json"], settings).out) as { checks: { name: string; message: string }[] };
  expect(checks.find((check) => check.name === "settings")?.message).toContain(forged);
});

test("an error of an admin command is one line without control characters", () => {
  const run = runAdmin(["models", "default", "fake/model"], "{}", forged);
  expect(run.code).toBe(1);
  expect(run.err).toContain(String.raw`a\u000aOK forged: fine\u001b[31m/settings.json: expected an object`);
  expect(run.err.trimEnd()).not.toContain("\n");
  expect(run.err).not.toContain("\u001b");
});

test("only nmr doctor loads the features; the other admin commands start without them", () => {
  const other = runAdmin(["models", "apply"], "{}");
  expect(other.loaded).toContain("admin/cli.ts");
  expect(other.loaded).not.toContain("features.ts");
  const thread = runAdmin(["thread", "help"], "{}");
  expect([thread.code, thread.loaded.includes("thread/cli.ts"), thread.loaded.includes("features.ts")]).toEqual([0, true, false]);
  expect(runAdmin(["doctor"], "{}").loaded).toContain("features.ts");
});
