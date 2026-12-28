import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defaults, languageId, launchFor, mergeOptions, nativeTypeScript } from "../../src/codetools/servers.ts";
import { text } from "../support/fake-api.ts";
import { dispose, fixture } from "./support.ts";

function withFolder(run: (root: string, put: (path: string) => string) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "numaru-servers-")));
  try {
    run(root, (path) => {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "", { mode: 0o755 });
      return file;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const install = (put: (path: string) => string, folder: string, seven: boolean) => {
  put(`${folder}node_modules/typescript/package.json`);
  if (!seven) put(`${folder}node_modules/typescript/lib/tsserver.js`);
  return put(`${folder}node_modules/.bin/tsc`);
};

test("the nearest TypeScript decides whether the compiler itself is the server", () =>
  withFolder((root, put) => {
    const seven = install(put, "", true);
    install(put, "old/", false);
    expect(nativeTypeScript(put("src/a.ts"), root)).toBe(seven);
    expect(nativeTypeScript(put("old/a.ts"), root)).toBeUndefined();
    const { typescript } = defaults;
    expect(launchFor("typescript", typescript!, join(root, "src/a.ts"), root)).toEqual({ command: seven, args: ["--lsp", "--stdio"], initialization: undefined });
    const own = launchFor("typescript", { ...typescript!, command: process.execPath }, join(root, "src/a.ts"), root);
    expect(own.command).toBe(process.execPath);
  }));

test("a compiler above the trusted folder or behind a link is not started", () =>
  withFolder((root, put) => {
    install(put, "", true);
    const inner = put("inner/a.ts");
    expect(nativeTypeScript(inner, join(root, "inner"))).toBeUndefined();
    mkdirSync(join(root, "linked"));
    symlinkSync(join(root, "node_modules"), join(root, "linked", "node_modules"));
    expect(nativeTypeScript(join(root, "linked", "a.ts"), join(root, "linked"))).toBeUndefined();
  }));

test("language ids follow the ending in the TypeScript family and the key elsewhere", () => {
  expect(["a.ts", "a.tsx", "a.jsx", "a.mjs", "a.cts"].map((name) => languageId(name, "typescript"))).toEqual(["typescript", "typescriptreact", "javascriptreact", "javascript", "typescript"]);
  expect(languageId("a.sh", "shellscript")).toBe("shellscript");
});

test("options of an entry are laid over the ones of numaru, and a prototype key stays data", () => {
  expect(mergeOptions({ tsserver: { a: 1, b: 2 }, list: [1] }, { tsserver: { b: 3 }, list: [2] })).toEqual({ tsserver: { a: 1, b: 3 }, list: [2] });
  mergeOptions({}, JSON.parse('{"__proto__":{"polluted":1}}'));
  expect(({} as { polluted?: number }).polluted).toBeUndefined();
});

test("a server gets its options and valid answers to what it asks", async () => {
  const fake = fixture("report");
  const servers = fake.shared.settings<{ servers: Record<string, object> }>("codetools").servers;
  fake.setSettings("codetools", { diagnosticsWaitMs: 1000, servers: { typescript: { ...servers.typescript, extensions: [".tsx"], initialization: { deep: { x: 1 } } } } });
  writeFileSync(join(fake.home, "view.tsx"), "");
  try {
    const answer = text(await fake.call("code_diagnostics", { path: "view.tsx" }));
    const seen = JSON.parse(answer.slice(answer.indexOf("{")));
    expect(seen.languageId).toBe("typescriptreact");
    expect(seen.options).toEqual({ deep: { x: 1 } });
    expect(seen.answers["911"]).toEqual([{ uri: expect.stringMatching(/^file:/), name: "workspace" }]);
    expect(seen.answers["912"]).toEqual([{ enable: true }, null]);
    expect(seen.answers["913"]).toBeUndefined();
  } finally {
    await dispose(fake);
  }
});

test("definitions outside the workspace are named and marked", async () => {
  const fake = fixture("outside");
  try {
    const lines = text(await fake.call("code_definition", { path: "main.ts", line: 1, column: 1 })).split("\n");
    expect(lines[0]).toBe("/usr/lib/outside.go:1:1 (outside the workspace)");
    expect(lines[1]).toBe("jdt://contents/A.class:1:1 (outside the workspace)");
    expect(lines[2]).toEndWith("main.ts:1:1");
  } finally {
    await dispose(fake);
  }
});

test("one language without a server does not hide the problems of the others", async () => {
  const fake = fixture();
  const servers = fake.shared.settings<{ servers: Record<string, object> }>("codetools").servers;
  fake.setSettings("codetools", { servers: { ...servers, python: { command: "numaru-impossible-server", args: [], extensions: [".py"] } } });
  writeFileSync(join(fake.home, "a.py"), "");
  try {
    const result = await fake.call("code_diagnostics", { path: "." });
    expect(result.isError).toBeUndefined();
    expect(text(result)).toMatch(/a\.py: not checked: Missing language server numaru-impossible-server/);
    expect(text(result)).toContain("main.ts:1:1 error");
  } finally {
    await dispose(fake);
  }
});

test("a search by name works in a workspace with more entries than the walk takes", async () => {
  const fake = fixture();
  const many = join(fake.home, "many");
  mkdirSync(many);
  for (let at = 0; at < 10_050; at++) writeFileSync(join(many, `${at}.txt`), "");
  try {
    expect(text(await fake.call("code_symbols", { query: "first" }))).toContain("first kind=12");
  } finally {
    await dispose(fake);
  }
});
