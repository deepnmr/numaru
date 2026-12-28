import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const skill = fileURLToPath(new URL("../../skills/debugging/", import.meta.url));
const runtimes = join(skill, "references", "runtimes");
const script = join(skill, "scripts", "bytes.mjs");
const read = (path: string) => readFileSync(path, "utf8");
const references = new Map(readdirSync(runtimes).map((name) => [name, read(join(runtimes, name))] as const));

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-debugging-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function bytes(...args: string[]) {
  const done = spawnSync("node", [script, ...args], { encoding: "utf8", cwd: dir });
  return { code: done.status, value: JSON.parse(done.stdout) as Record<string, unknown> };
}
function file(name: string, ...parts: (string | Buffer)[]) {
  const path = join(dir, name);
  writeFileSync(path, Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : part))));
  return path;
}
const zeros = (count: number) => Buffer.alloc(count);
const noise = (count: number) => Buffer.from(Array.from({ length: count }, (_, index) => (index * 151 + 7) % 31));

test("the skill sends every runtime to its reference, and each reference names only files that exist", () => {
  const main = read(join(skill, "SKILL.md"));
  for (const name of ["python.md", "node.md", "rust.md", "go.md", "native-binary.md", "bundled-js-binary.md"]) {
    expect(references.has(name)).toBe(true);
    expect(main).toContain(`references/runtimes/${name}`);
  }
  expect([...references.keys()].toSorted()).toEqual(["bundled-js-binary.md", "go.md", "native-binary.md", "node.md", "python.md", "rust.md"]);
  for (const [name, text] of references) {
    for (const [, linked] of text.matchAll(/`([a-z-]+\.md)`/g)) expect([name, linked, references.has(linked!)]).toEqual([name, linked, true]);
    for (const [, command] of text.matchAll(/bytes\.mjs (\w+)/g)) expect([name, command]).toEqual([name, expect.stringMatching(/^(identify|find|carve|asar|template|body)$/)]);
    expect([name, /^## Cleanup$/m.test(text)]).toEqual([name, true]);
  }
  for (const [, path] of main.matchAll(/<this skill>\/(scripts\/[a-z]+\.mjs)/g)) expect(existsSync(join(skill, path!))).toBe(true);
});

test("identify finds every marker the bundler table names, and calls a plain binary native", () => {
  const table = references.get("bundled-js-binary.md")!;
  const rows = table.slice(table.indexOf("| Marker |"), table.indexOf("When two match")).split("\n").slice(2).filter((row) => row.startsWith("| `"));
  expect(rows).toHaveLength(8);
  const source = read(script);
  const known = source.slice(source.indexOf("BUNDLERS = {"), source.indexOf("};", source.indexOf("BUNDLERS = {")));
  for (const row of rows) {
    const cell = row.split(" | ")[0]!;
    for (const [, marker] of cell.matchAll(/`([^`]+)`/g)) {
      const raw = marker!.replace(/\\x([0-9a-f]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
      const path = file("one.bin", "\x7fELF", noise(64), raw, noise(64));
      const found = bytes("identify", path).value;
      expect([marker, found.verdict]).toEqual([marker, "bundled"]);
      expect(known).toContain(`"${marker}"`);
    }
  }
  const plain = bytes("identify", file("plain.bin", "\x7fELF", noise(4096), "NODE_SEA_BLOB NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0"));
  expect(plain.value).toMatchObject({ format: "ELF", verdict: "native", bunProgram: false, next: "references/runtimes/native-binary.md" });
  expect(Object.keys(plain.value.hints as object)).toContain("NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0");
});

test("find keeps the short interpolation that strings -n 8 drops", () => {
  const path = file("template.bin", noise(32), "\x00<INSTRUCTIONS>\n${x}\n</INSTRUCTIONS>\x00", noise(32), "${x}");
  const found = bytes("find", path, "${x}", "--context", "16", "--limit", "1");
  expect(found.code).toBe(0);
  expect(found.value).toMatchObject({ count: 2, offsets: [48] });
  expect((found.value.contexts as { text: string }[])[0]!.text).toBe("\\x00<INSTRUCTIONS>\\n${x}\\n</INSTRUCTIONS>");
  const strings = spawnSync("strings", ["-n", "8", path], { encoding: "utf8" });
  if (strings.status === 0) expect(strings.stdout).not.toContain("${x}");
  expect(bytes("find", path, "--hex", "00 3c 49").value).toMatchObject({ count: 1, offsets: [32] });
});

test("carve takes the main module of a Bun program and a single-string bundle up to the zero run", () => {
  const trailer = "\n---- Bun! ----\n";
  const runtime = ["\x7fELF", noise(100), "// @bun runtime constant", noise(50), trailer, noise(200)];
  const module = "// @bun\n// app.js\nconsole.log(`v=${1}`);\n";
  const program = file("program", ...runtime, zeros(2048), module, "\x00/$bunfs/root/app\x00", noise(20), trailer, zeros(64));
  expect(bytes("identify", program).value).toMatchObject({ verdict: "bundled", bunProgram: true });
  const out = join(dir, "main.js");
  const carved = bytes("carve", program, "--out", out);
  expect(carved.value).toMatchObject({ marker: "the last // @bun before the Bun trailer", bytes: module.length });
  expect(read(out)).toBe(module);
  expect(bytes("identify", file("runtime", ...runtime)).value.bunProgram).toBe(false);

  const bundle = "#!/usr/bin/env node\n'use strict';\nmodule.exports = 1;\n";
  const single = file("single", noise(300), bundle, zeros(1500), noise(40));
  expect(bytes("carve", single, "--out", out).value).toMatchObject({ start: 300, end: 300 + bundle.length, marker: "#!/usr/bin/env", endsAt: "1024 zero bytes" });
  expect(read(out)).toBe(bundle);
  expect(bytes("carve", single, "--out", out, "--from", "320", "--until", "333").value).toMatchObject({ bytes: 13, marker: "--from", endsAt: "--until" });
  const none = bytes("carve", file("none", noise(500)), "--out", out);
  expect(none.code).toBe(1);
  expect(String(none.value.error)).toContain("no bundle start found");
});

test("asar cuts out only an archive whose Pickle header and JSON index agree", () => {
  const contents = ["console.log('main')\n", '{"name":"app"}\n'];
  const index = JSON.stringify({ files: { "main.js": { size: contents[0]!.length, offset: "0" }, lib: { files: { "package.json": { size: contents[1]!.length, offset: String(contents[0]!.length) }, "big.node": { size: 999999, unpacked: true } } } } });
  const padded = Math.ceil(index.length / 4) * 4;
  const head = Buffer.alloc(16);
  [4, padded + 8, padded + 4, index.length].forEach((value, slot) => head.writeUInt32LE(value, slot * 4));
  const archive = Buffer.concat([head, Buffer.from(index.padEnd(padded, "\0")), Buffer.from(contents.join(""))]);
  const decoy = Buffer.concat([Buffer.alloc(16, 7), Buffer.from('{"files":{"x":{"size":1,"offset":"0"}}}')]);
  const out = join(dir, "app.asar");
  const found = bytes("asar", file("electron", noise(500), decoy, noise(100), archive, noise(77)), "--out", out);
  expect(found.value).toMatchObject({ offset: 500 + decoy.length + 100, files: 2, bytes: archive.length, others: [] });
  expect(readFileSync(out).equals(archive)).toBe(true);
  expect(bytes("asar", file("decoy", noise(50), decoy), "--out", out).code).toBe(1);
});

test("template and body follow nesting, strings and destructured parameters", () => {
  const source = 'var x=1;const t=`<I>\n${x}\n${ {a:"}"}.a + `in${"`"}ner` }</I>`;function f({a, b, ...c}){ if(a){ return "}" } /* } */ return `${b}` } const g=(p)=>p+1, h=2;';
  const path = file("bundle.js", source);
  const literal = '`<I>\n${x}\n${ {a:"}"}.a + `in${"`"}ner` }</I>`';
  expect(bytes("template", path, "--at", String(source.indexOf("`<I>"))).value).toMatchObject({ text: literal, start: 16 });
  expect(bytes("body", path, "--at", String(source.indexOf("function f"))).value.text).toBe('function f({a, b, ...c}){ if(a){ return "}" } /* } */ return `${b}` }');
  expect(bytes("body", path, "--at", String(source.indexOf("(p)"))).value.text).toBe("(p)=>p+1");
  const wrong = bytes("template", path, "--at", "3");
  expect(wrong.code).toBe(1);
  expect(String(wrong.value.error)).toContain("no backtick");
  expect(bytes("template", file("open.js", "`never ${ closed"), "--at", "0").code).toBe(1);
});
