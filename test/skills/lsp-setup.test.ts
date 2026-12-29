import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { schemaProblems } from "../../src/core/schema.ts";
import { codetools } from "../../src/codetools/index.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const skill = join(repo, "skills", "lsp-setup");
const server = join(repo, "test", "codetools", "fixtures", "server.mjs");
interface Known {
  language: string;
  key: string;
  reference?: string;
  extensions: string[];
  servers: { command: string; args: string[] }[];
}
const { languages, slowTimings } = (await import(join(skill, "scripts", "servers.mjs"))) as { languages: Known[]; slowTimings: Record<string, number> };
const schema = codetools.settings!.schema;
const numaru = codetools.settings!.defaults.servers as Record<string, { command: string; args: string[]; extensions: string[] }>;

let dir: string;
let bin: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-lsp-setup-")));
  bin = join(dir, "bin");
  mkdirSync(bin);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function node(script: string, args: string[], cwd = dir) {
  const done = spawnSync(process.execPath, [join(skill, "scripts", script), ...args], { encoding: "utf8", cwd, env: { PATH: bin, HOME: dir }, timeout: 30_000 });
  return { code: done.status, out: done.stdout, err: done.stderr };
}
function file(path: string, text = "") {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}
function program(path: string) {
  file(path, "#!/bin/sh\nexit 0\n");
  chmodSync(join(dir, path), 0o755);
}
const settings = (codetoolsSection: object) => {
  file("settings.json", JSON.stringify({ codetools: codetoolsSection }));
  return join(dir, "settings.json");
};
interface Result {
  language: string;
  key: string;
  state: string;
  located: { path: string; onlyWhenTrusted: boolean } | null;
  install: string | null;
  uncovered: string[];
  otherInstalled: string[];
  suggestion: { command: string; args: string[]; extensions: string[] } | null;
}
const detect = (...args: string[]) => {
  const done = node("detect.mjs", [dir, "--json", ...args]);
  expect(done.err).toBe("");
  return JSON.parse(done.out) as { results: Result[]; settings: { problems: string[] }; snippet: { codetools: Record<string, unknown> } | null };
};

test("the table agrees with numaru's own servers and every language has its text", () => {
  for (const [key, entry] of Object.entries(numaru)) {
    const known = languages.find((language) => language.key === key)!;
    expect(known.servers.map((item) => [item.command, item.args])).toContainEqual([entry.command, entry.args]);
    for (const ending of entry.extensions) expect(known.extensions).toContain(ending);
  }
  const guide = readFileSync(join(skill, "SKILL.md"), "utf8");
  const texts = readdirSync(join(skill, "references"));
  for (const language of languages) {
    const name = `${language.reference ?? language.language}.md`;
    expect(texts).toContain(name);
    expect(guide).toContain(`DIR/references/${name}`);
    const text = readFileSync(join(skill, "references", name), "utf8");
    expect([name, text.includes(`"${language.key}"`)]).toEqual([name, true]);
    for (const item of language.servers) expect([name, item.command, text.includes(item.command)]).toEqual([name, item.command, true]);
    for (const ending of language.extensions) {
      expect([name, ending, text.includes(ending)]).toEqual([name, ending, true]);
      expect([ending, guide.includes(ending)]).toEqual([ending, true]);
    }
    for (const [, json] of text.matchAll(/```json\n([\s\S]*?)```/g)) if (json!.trim().startsWith("{ \"codetools\"")) expect([name, schemaProblems(JSON.parse(json!).codetools, schema, "codetools")]).toEqual([name, []]);
  }
  for (const name of texts) expect(guide).toContain(`DIR/references/${name}`);
  expect(new Set(languages.map((language) => language.key)).size).toBe(languages.length);
});

test("detect finds the languages, skips build folders and says what numaru would start", () => {
  for (const path of ["src/a.ts", "src/b.mjs", "lib/c.zig", "Dockerfile", "app.py", "node_modules/x/y.rb", "target/z.java"]) file(path);
  program("bin/zls");
  program("bin/basedpyright-langserver");
  program("node_modules/.bin/typescript-language-server");
  const report = detect("--settings", join(dir, "absent.json"));
  const by = Object.fromEntries(report.results.map((result) => [result.language, result]));
  expect(Object.keys(by).sort()).toEqual(["dockerfile", "python", "typescript", "zig"]);
  expect(by.typescript).toMatchObject({ state: "numaru default", located: { path: join(dir, "node_modules", ".bin", "typescript-language-server"), onlyWhenTrusted: true }, uncovered: [] });
  expect(by.zig).toMatchObject({ state: "not set up", located: null, otherInstalled: ["zls"], suggestion: { command: "zls", args: [], extensions: [".zig", ".zon"] } });
  expect(by.python).toMatchObject({ state: "numaru default", located: null, otherInstalled: ["basedpyright-langserver"], suggestion: { command: "basedpyright-langserver", args: ["--stdio"], extensions: [".py", ".pyi"] } });
  expect(by.python!.install).toBeNull();
  expect(by.zig!.install).toBeNull();
  expect(by.dockerfile).toMatchObject({ state: "not set up", install: "npm install -D dockerfile-language-server-nodejs" });
  const text = node("detect.mjs", [dir, "--settings", join(dir, "absent.json")]).out;
  expect(text).toContain("[ADD ] zig");
  expect(text).toContain("[MISS] dockerfile");
  expect(text).toContain("no server in numaru for: .zig");
  expect(text).toContain("3 of 4 language(s) without a usable server in numaru yet");
});

test("Objective-C has entries of its own, and Kotlin talks over standard input and output", () => {
  for (const path of ["a.swift", "b.m", "c.mm", "d.kt"]) file(path);
  const { results, snippet } = detect("--settings", join(dir, "absent.json"));
  // The key is the language id the server gets: under "swift" it would read Objective-C as Swift.
  expect(results.map((result) => [result.key, result.suggestion])).toEqual([
    ["kotlin", { command: "kotlin-lsp", args: ["--stdio"], extensions: [".kt", ".kts"] }],
    ["swift", { command: "sourcekit-lsp", args: [], extensions: [".swift"] }],
    ["objective-c", { command: "sourcekit-lsp", args: [], extensions: [".m"] }],
    ["objective-cpp", { command: "sourcekit-lsp", args: [], extensions: [".mm"] }],
  ]);
  expect(schemaProblems(snippet!.codetools, schema, "codetools")).toEqual([]);
});

test("the snippet keeps what the settings hold, passes numaru's check, and gives slow servers time", () => {
  file("Main.java");
  file("x.go");
  const path = settings({ timeoutMs: 90000, servers: { lua: { command: "lua-language-server", args: [], extensions: [".lua"] } } });
  const { snippet, results } = detect("--settings", path);
  expect(results.map((result) => [result.language, result.state])).toEqual([["go", "numaru default"], ["java", "not set up"]]);
  expect(snippet!.codetools).toEqual({
    timeoutMs: 90000,
    diagnosticsWaitMs: slowTimings.diagnosticsWaitMs,
    servers: { lua: { command: "lua-language-server", args: [], extensions: [".lua"] }, java: { command: "jdtls", args: [], extensions: [".java"] } },
  });
  expect(schemaProblems(snippet!.codetools, schema, "codetools")).toEqual([]);
  expect(JSON.parse(node("detect.mjs", [dir, "--snippet", "--settings", path]).out)).toEqual(snippet!);
  const wrong = detect("--settings", settings({ servers: { zig: { command: "zls", extensions: [".zig"], priority: 1 } } }));
  expect(wrong.settings.problems).toEqual(["codetools.servers.zig.args: required", "codetools.servers.zig.priority: unknown key"]);
  expect(node("detect.mjs", [join(dir, "nothing")]).code).toBe(2);
});

test("verify starts the server numaru would start and reports its diagnostics", () => {
  file("main.zig", "first();\n");
  const path = settings({ servers: { zig: { command: process.execPath, args: [server], extensions: [".zig"] } } });
  const done = node("verify.mjs", [join(dir, "main.zig"), `--settings=${path}`, "--wait=5000"]);
  expect(done.code).toBe(0);
  expect(done.out).toContain(`OK ${join(dir, "main.zig")}: the server answered`);
  expect(done.out).toContain("1 diagnostic(s)");
  expect(done.out).toContain("main.zig:1:1 error é漢 first();");
});

test("verify fails without the program or with a broken server, and skips an ending nobody serves", () => {
  file("a.zig");
  file("a.unknown");
  file("a.go");
  const zig = (args: string[], command: string = process.execPath) => settings({ servers: { zig: { command, args, extensions: [".zig"] } } });
  expect(node("verify.mjs", [join(dir, "a.unknown"), `--settings=${zig([])}`])).toMatchObject({ code: 3, out: expect.stringContaining("SKIP") });
  expect(node("verify.mjs", [join(dir, "a.go"), `--settings=${zig([])}`])).toMatchObject({ code: 1, out: expect.stringContaining("language server not installed (gopls, entry go)\ninstall: go install golang.org/x/tools/gopls@latest") });
  expect(node("verify.mjs", [join(dir, "a.zig"), `--settings=${zig([server, "exit"])}`])).toMatchObject({ code: 1, out: expect.stringContaining("FAIL") });
  const silent = node("verify.mjs", [join(dir, "a.zig"), `--settings=${zig([server, "never"])}`, "--timeout=500"]);
  expect(silent).toMatchObject({ code: 1, out: expect.stringContaining("timed out") });
  expect(node("verify.mjs", [join(dir, "a.zig"), `--settings=${settings({ servers: { zig: { command: "zls" } } })}`])).toMatchObject({ code: 1, out: expect.stringContaining("would not be accepted") });
  expect(node("verify.mjs", []).code).toBe(2);
  expect(node("verify.mjs", [join(dir, "missing.zig")]).code).toBe(2);
});
