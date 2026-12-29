import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { bunProject, chooseFormatter, format } from "../../src/edits/format.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake;
let bin: string;
const saved = process.env.PATH;
beforeEach(() => {
  fake = createFake(format);
  bin = join(fake.home, "tools");
  mkdirSync(bin);
  process.env.PATH = `${bin}:/usr/bin:/bin`;
});
afterEach(() => {
  process.env.PATH = saved;
  fake.dispose();
});

const program = (dir: string, name: string, script: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, name), 0o755);
};
const put = (name: string, text: string) => writeFileSync(join(fake.home, name), text);
const get = (name: string) => readFileSync(join(fake.home, name), "utf8");
const edited = async (path: string, id = "1") =>
  (await fake.fire("tool_result", { toolName: "write", toolCallId: id, input: { path, content: "" }, content: [{ type: "text", text: "ok" }], isError: false }))[0];

test("the project's files choose the formatter", () => {
  const pick = (names: string[], file: string, py = "") => chooseFormatter(names, file, () => py)?.tool;
  expect(pick(["biome.json", ".prettierrc"], "a.ts")).toBe("biome");
  expect(pick([".prettierrc.yaml"], "a.ts")).toBe("prettier");
  expect(pick(["prettier.config.mjs"], "a.css")).toBe("prettier");
  expect(pick(["Cargo.toml"], "a.rs")).toBe("rustfmt");
  expect(pick(["Cargo.toml"], "a.ts")).toBeUndefined();
  expect(pick(["go.mod"], "a.go")).toBe("gofmt");
  expect(pick(["pyproject.toml"], "a.py", "[project]\n[tool.ruff]\n")).toBe("ruff");
  expect(pick(["pyproject.toml"], "a.py", "[project]\n")).toBeUndefined();
  expect(pick(["package.json"], "a.ts")).toBeUndefined();
});

test("a changed file is told to the agent, an unchanged one is not", async () => {
  put("go.mod", "");
  put("a.go", "x");
  program(bin, "gofmt", 'printf "x\\ny\\n"');
  const result = await edited("a.go");
  expect(result?.content?.[1]?.text).toContain("numaru formatted a.go with gofmt (+2/-0 lines)");
  expect(get("a.go")).toBe("x\ny\n");
  expect(await edited("a.go")).toBeUndefined();
});

test("a formatter that fails or hangs leaves the file as it was", async () => {
  put("go.mod", "");
  put("a.go", "x");
  program(bin, "gofmt", 'echo broken; exit 1');
  expect(await edited("a.go")).toBeUndefined();
  expect(get("a.go")).toBe("x");
  fake.setSettings("format", { timeoutMs: 1500 });
  program(bin, "gofmt", 'echo half; sleep 20');
  const start = Date.now();
  expect(await edited("a.go")).toBeUndefined();
  expect(Date.now() - start).toBeLessThan(8000);
  expect(get("a.go")).toBe("x");
});

test("programs of the project and prettier run only in a trusted workspace", async () => {
  put(".prettierrc", "{}");
  put("a.ts", "x");
  program(bin, "prettier", 'echo global');
  expect(await edited("a.ts")).toBeUndefined();
  expect(get("a.ts")).toBe("x");
  expect(fake.notes.at(-1)?.message).toContain("trustedWorkspaces");
  await edited("a.ts");
  expect(fake.notes).toHaveLength(1);
  fake.api.settings.set({ trustedWorkspaces: [realpathSync(fake.home)] });
  program(join(fake.home, "node_modules", ".bin"), "prettier", 'echo local');
  expect((await edited("a.ts"))?.content?.[1]?.text).toContain("with prettier");
  expect(get("a.ts")).toBe("local\n");
});

test("a missing formatter is a note, or an error when it is required", async () => {
  put("ruff.toml", "");
  put("a.py", "x");
  process.env.PATH = "/usr/bin:/bin";
  expect(await edited("a.py")).toBeUndefined();
  await edited("a.py");
  expect(fake.notes).toHaveLength(1);
  await fake.fire("session_start", { reason: "new" });
  await edited("a.py");
  expect(fake.notes).toHaveLength(2);
  fake.setSettings("format", { mode: "required" });
  expect(await edited("a.py")).toMatchObject({ isError: true });
});

test("ignored, large, foreign and switched-off files are left alone", async () => {
  execFileSync("git", ["init", "-q", fake.home]);
  put(".gitignore", "made.go\n");
  put("go.mod", "");
  program(bin, "gofmt", 'echo done');
  put("made.go", "x");
  expect(await edited("made.go")).toBeUndefined();
  put("a.go", "x".repeat(20));
  fake.setSettings("format", { maxFileBytes: 10 });
  expect(await edited("a.go")).toBeUndefined();
  fake.setSettings("format", { maxFileBytes: 1000, languages: { go: false } });
  expect(await edited("a.go")).toBeUndefined();
  fake.setSettings("format", { languages: {}, mode: "off" });
  expect(await edited("a.go")).toBeUndefined();
  fake.setSettings("format", { mode: "best-effort" });
  expect(await edited("../outside.go")).toBeUndefined();
  expect(await edited("a.go")).toBeDefined();
});

test("while another edit of the same file is at work nothing is formatted", async () => {
  put("go.mod", "");
  put("a.go", "x");
  program(bin, "gofmt", 'echo done');
  await fake.fire("tool_call", { toolName: "edit", toolCallId: "1", input: { path: "a.go" } });
  await fake.fire("tool_call", { toolName: "edit", toolCallId: "2", input: { path: "./a.go" } });
  expect(await edited("a.go", "1")).toBeUndefined();
  expect(get("a.go")).toBe("x");
  expect(await edited("a.go", "2")).toBeDefined();
});

test("what somebody else writes while the formatter runs is kept, whether it fails or succeeds", async () => {
  put("go.mod", "");
  for (const end of ["exit 1", "exit 0"]) {
    put("a.go", "EDIT A");
    program(bin, "gofmt", `cat > /dev/null; echo formatted; touch started; while [ ! -f go ]; do sleep 0.05; done; ${end}`);
    const formatting = edited("a.go");
    while (!existsSync(join(fake.home, "started"))) await Bun.sleep(10);
    put("a.go", "EDIT B");
    put("go", "");
    expect(await formatting).toBeUndefined();
    expect(get("a.go")).toBe("EDIT B");
    for (const name of ["started", "go"]) rmSync(join(fake.home, name));
  }
});

test("the formatter gets the text on its input and the name of the file; no output is no result", async () => {
  put("ruff.toml", "");
  put("a.py", "text");
  program(bin, "ruff", 'printf "%s|" "$@"; cat');
  await edited("a.py");
  expect(get("a.py")).toBe(`format|--stdin-filename|${join(realpathSync(fake.home), "a.py")}|-|text`);
  program(bin, "ruff", "cat > /dev/null");
  expect(await edited("a.py")).toBeUndefined();
  expect(get("a.py")).toContain("text");
});

test("with format.bun a Bun project's prettier settings are served by the formatter of bun, unless a script of the project takes its name", async () => {
  put(".prettierrc", "{}");
  put("bun.lock", "");
  put("a.ts", "x=1");
  fake.api.settings.set({ trustedWorkspaces: [realpathSync(fake.home)] });
  program(bin, "prettier", "echo prettier");
  // This bun formats under fmt only; under format it runs nothing.
  program(bin, "bun", '[ "$1" = fmt ] || exit 1; case "$2" in --stdin-filepath=*) sed "s/=/ = /";; *) exit 2;; esac');
  expect((await edited("a.ts"))?.content?.[1]?.text).toContain("with prettier");
  put("a.ts", "x=1");
  fake.setSettings("format", { bun: true });
  expect((await edited("a.ts"))?.content?.[1]?.text).toContain("numaru formatted a.ts with bun fmt");
  expect(get("a.ts")).toBe("x = 1");
  put("package.json", JSON.stringify({ scripts: { fmt: "echo own" } }));
  put("a.ts", "x=1");
  expect((await edited("a.ts"))?.content?.[1]?.text).toContain("with prettier");
  rmSync(join(fake.home, "package.json"));
  rmSync(join(fake.home, "bun.lock"));
  put("a.ts", "x=1");
  expect((await edited("a.ts"))?.content?.[1]?.text).toContain("with prettier");
  put("package.json", JSON.stringify({ packageManager: "bun@1.5.0" }));
  // A bun without a formatter of either name leaves prettier at work.
  program(bin, "bun", "exit 1");
  put("a.ts", "x=1");
  expect((await edited("a.ts"))?.content?.[1]?.text).toContain("with prettier");
  program(bin, "bun", '[ "$1" = format ] || exit 1; sed "s/=/ := /"');
  put("a.ts", "x=1");
  expect((await edited("a.ts"))?.content?.[1]?.text).toContain("with bun format");
  expect(get("a.ts")).toBe("x := 1");
});

test("the walk to a Bun project stops at the home folder also when the path to it goes through a link", () => {
  const real = join(fake.home, "real-home");
  mkdirSync(join(real, "work", "app"), { recursive: true });
  writeFileSync(join(real, "bun.lock"), "");
  symlinkSync(real, join(fake.home, "home-link"));
  expect(bunProject(join(real, "work", "app"), join(fake.home, "home-link"))).toBeUndefined();
  expect(bunProject(join(fake.home, "home-link", "work", "app"), real)).toBeUndefined();
  writeFileSync(join(real, "work", "bun.lock"), "");
  expect(bunProject(join(real, "work", "app"), join(fake.home, "home-link"))).toBe(join(real, "work"));
});
