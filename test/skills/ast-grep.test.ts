import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const skill = join(repo, "skills", "ast-grep");
const helper = join(skill, "scripts", "sg.mjs");
/** Files that third-party/ast-grep/ast-grep-skill holds: LICENSE and references/<name>.md of ast-grep-skill, commit 3148c69c370a51afb661b9f37879c0bd7cf0cc3b, MIT. */
const upstream = ["LICENSE", ...["cli", "install", "patterns", "pitfalls", "recipes", "sgconfig", "yaml-rules"].map((name) => `${name}.md`)];

let dir: string;
let bin: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-ast-grep-")));
  bin = join(dir, "bin");
  mkdirSync(bin);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const env = (extra: Record<string, string> = {}) => ({ PATH: bin, HOME: dir, NUMARU_HOME: join(dir, "home"), ...extra });
function run(args: string[], extra: Record<string, string> = {}) {
  const done = spawnSync(process.execPath, [helper, ...args], { encoding: "utf8", cwd: dir, env: env(extra) });
  return { code: done.status, out: done.stdout, err: done.stderr };
}
function program(path: string, body: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!${process.execPath}\n${body}`);
  chmodSync(path, 0o755);
  return path;
}
/** An ast-grep that writes every call to calls.jsonl and answers like the real one. */
function fake(path = join(bin, "ast-grep"), behaviour = "") {
  return program(
    path,
    `const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, "calls.jsonl"))}, JSON.stringify(args) + "\\n");
if (args[0] === "--version") { console.log("ast-grep 0.45.0"); process.exit(0); }
${behaviour}
const at = (line, column) => ({ line, column });
const match = (file, line, text, replacement) => ({ file, text, range: { start: at(line, 4), end: at(line, 9) }, lines: text, language: "TypeScript", ...(replacement ? { replacement } : {}) });
const rewrite = args.includes("-r");
if (args.includes("--json=compact")) console.log(JSON.stringify([match("b.ts", 2, "log(1)", rewrite && "info(1)"), match("a.ts", 0, "log(2)", rewrite && "info(2)"), match("a.ts", 9, "log(3)", rewrite && "info(3)")]));
else if (args.includes("--update-all")) console.log("Applied 3 changes");
else console.log("plain " + args.join(" "));
`,
  );
}
const calls = () => (existsSync(join(dir, "calls.jsonl")) ? readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : []);

test("the offline check refuses regular expressions and incomplete code, and lets code through", () => {
  const refused: [string, string, string][] = [
    ["\\w+", "ts", "\\w"],
    ["foo(.*)", "ts", ".*"],
    ["x[a-z]", "ts", "character class"],
    ["foo | bar", "js", "bitwise or"],
    ["def $F($$$):", "py", "':'"],
    ["class $C:", "python", "':'"],
    ["async function $NAME", "tsx", "parameters and body"],
    ["func $NAME", "golang", "func"],
    ["fn $NAME", "rs", "-> ()"],
  ];
  for (const [pattern, lang, hint] of refused) {
    const done = run(["validate", pattern, "--lang", lang]);
    expect([pattern, done.code]).toEqual([pattern, 2]);
    expect(done.out).toContain(hint);
  }
  for (const pattern of ["console.log($MSG)", "$A[0]", "$A || $B", "split('a|b')", "def $F($$$)", "foo($$$ARGS)", "$$$.x"]) expect([pattern, run(["validate", pattern, "--lang", "ts"]).code]).toEqual([pattern, 0]);
  expect(run(["validate", "x", "--lang", "klingon"])).toMatchObject({ code: 1, err: expect.stringContaining("unknown language") });
  expect(calls()).toEqual([]);
});

test("a refused pattern never reaches ast-grep unless forced", () => {
  fake();
  expect(run(["search", "\\w+", "--lang", "ts"]).code).toBe(2);
  expect(run(["replace", "log($A)", "a|b", "--lang", "ts"])).toMatchObject({ code: 2, err: expect.stringContaining("rewrite:") });
  expect(calls()).toEqual([]);
  expect(run(["-q", "search", "\\w+", "--lang", "ts", "--force"]).code).toBe(0);
  expect(calls()).toHaveLength(1);
});

test("search lists matches by file, from line 1, with the number of files", () => {
  fake();
  const done = run(["-q", "search", "log($A)", "--lang", "ts", "--globs", "!**/*.test.ts", "-C", "2", "src"]);
  expect(done.code).toBe(0);
  expect(done.out).toBe("a.ts (2 matches)\n  a.ts:1:5  log(2)\n  a.ts:10:5  log(3)\nb.ts (1 match)\n  b.ts:3:5  log(1)\n3 matches in 2 file(s)\n");
  expect(calls()).toEqual([["run", "-p", "log($A)", "--json=compact", "--lang", "typescript", "-C", "2", "--globs", "!**/*.test.ts", "src"]]);
  expect(JSON.parse(run(["-q", "search", "log($A)", "--json-out"]).out)).toHaveLength(3);
  expect(calls()[1]!.at(-1)).toBe(".");
});

test("replace previews in one run and writes in a second one without --json", () => {
  fake();
  const preview = run(["-q", "replace", "log($A)", "info($A)", "--lang", "js", "src"]);
  expect(preview.code).toBe(0);
  expect(preview.out).toStartWith("DRY-RUN: would rewrite 3 match(es) in 2 file(s):\n");
  expect(preview.out).toContain("  a.ts:1:5  log(2)\n    -> info(2)\n");
  expect(preview.out).toContain("--apply");
  expect(calls()).toEqual([["run", "-p", "log($A)", "-r", "info($A)", "--json=compact", "--lang", "javascript", "src"]]);
  const applied = run(["-q", "replace", "log($A)", "info($A)", "--lang", "js", "src", "--apply"]);
  expect(applied).toMatchObject({ code: 0, out: "APPLIED: rewrote 3 match(es) in 2 file(s).\n" });
  const [first, second] = calls().slice(1);
  expect(first).toContain("--json=compact");
  expect(first).not.toContain("--update-all");
  expect(second).toEqual(["run", "-p", "log($A)", "-r", "info($A)", "--update-all", "--lang", "javascript", "src"]);
});

test("nothing to rewrite stops after the preview; a failing or slow ast-grep has its own exit code", () => {
  fake(join(bin, "ast-grep"), `if (process.env.MODE === "none") { console.log("[]"); process.exit(1); }
if (process.env.MODE === "fail") { console.error("bad pattern"); process.exit(2); }
if (process.env.MODE === "slow") setTimeout(() => {}, 60000);
else if (process.env.MODE === "cut") { console.log('[\\n{"file":"a.ts","text":"x","range":{"start":{"line":0,"column":0}}},\\n{"file":"b.ts","te'); process.exit(0); }`);
  expect(run(["-q", "replace", "a($X)", "b($X)", "--apply"], { MODE: "none" })).toMatchObject({ code: 0, out: "no matches; nothing to rewrite.\n" });
  expect(calls()).toHaveLength(1);
  expect(run(["-q", "search", "a($X)"], { MODE: "fail" })).toMatchObject({ code: 4, err: expect.stringContaining("bad pattern") });
  expect(run(["-q", "--timeout", "0.5", "search", "a($X)"], { MODE: "slow" })).toMatchObject({ code: 5, err: expect.stringContaining("0.5 s") });
  expect(run(["-q", "search", "a($X)"], { MODE: "cut" }).out).toContain("1 match in 1 file(s)");
});

test("scan, test and new pass their options to ast-grep", () => {
  fake();
  expect(run(["-q", "scan", "src", "-r", "rules/x.yml", "--report-style", "short", "-U"]).out).toBe("plain scan -r rules/x.yml --report-style short -U src\n");
  expect(run(["-q", "scan", "--format", "github", "src"]).out).toBe("plain scan --format github src\n");
  expect(run(["-q", "scan", "--format", "json"])).toMatchObject({ code: 1, err: expect.stringContaining("github or sarif") });
  expect(readFileSync(join(skill, "references", "helper.md"), "utf8")).toMatch(/`--format github\\\|sarif` \(machine output: `github` prints workflow commands that GitHub Actions turns into annotations/);
  expect(run(["-q", "test", "-c", "sgconfig.yml", "-t", "tests", "--update"]).out).toBe("plain test -c sgconfig.yml -t tests -U\n");
  expect(run(["-q", "new", "rule", "no-log", "--lang", "ts", "-y"]).out).toBe("plain new rule no-log --lang ts --yes\n");
  expect(run(["new", "thing"]).code).toBe(1);
  expect(run(["search"]).code).toBe(1);
  expect(run(["search", "x", "--bogus"]).code).toBe(1);
});

test("setgroups called sg is never taken for ast-grep; an sg that is ast-grep is", () => {
  program(join(bin, "sg"), `console.error("sg: usage"); process.exit(1);`);
  const doctor = run(["doctor"]);
  const homebrew = ["/opt/homebrew/bin", "/usr/local/bin"].flatMap((folder) => [join(folder, "ast-grep"), join(folder, "sg")]).filter((path) => existsSync(path));
  expect(doctor.out).not.toContain(join(bin, "sg"));
  if (homebrew.length === 0) {
    expect(doctor).toMatchObject({ code: 1, out: expect.stringContaining("NOT FOUND") });
    const missing = run(["search", "x($A)"]);
    expect(missing.code).toBe(3);
    expect(missing.err).toContain("sg.mjs install");
    expect(missing.err).toContain("npm install -D @ast-grep/cli@0.45.0");
  } else expect(homebrew.some((path) => doctor.out.includes(path))).toBe(true);
  rmSync(join(bin, "sg"));
  fake(join(bin, "sg"));
  expect(run(["doctor"]).out).toContain(`ast-grep: ${join(bin, "sg")}`);
  fake(join(dir, "home", "ast-grep", "bin", "ast-grep"));
  expect(run(["doctor"]).out).toContain(`ast-grep: ${join(dir, "home", "ast-grep", "bin", "ast-grep")}`);
  expect(run(["doctor"], { NUMARU_AST_GREP: join(bin, "sg") }).out).toContain(`ast-grep: ${join(bin, "sg")}`);
});

const platform = ({ "linux-x64": "linux-x64-gnu", "linux-arm64": "linux-arm64-gnu", "darwin-arm64": "darwin-arm64", "darwin-x64": "darwin-x64" } as Record<string, string>)[`${process.platform}-${process.arch}`];
test("install puts the pinned version into numaru's folder with npm and never globally", () => {
  program(
    join(bin, "npm"),
    `const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(join(dir, "npm.json"))}, JSON.stringify(args));
const prefix = args[args.indexOf("--prefix") + 1];
const target = path.join(prefix, "node_modules", "@ast-grep", "cli-${platform}", "ast-grep");
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, fs.readFileSync(${JSON.stringify(fake(join(dir, "template", "ast-grep")))}));
`,
  );
  const done = run(["-q", "install"]);
  expect(done.code).toBe(0);
  const own = join(dir, "home", "ast-grep", "bin", "ast-grep");
  expect(done.out).toContain(own);
  const args = JSON.parse(readFileSync(join(dir, "npm.json"), "utf8")) as string[];
  expect(args).toEqual(["install", "--prefix", join(dir, "home", "ast-grep", "npm"), "--no-audit", "--no-fund", "--ignore-scripts", "--no-save", "@ast-grep/cli@0.45.0"]);
  expect(args.some((arg) => ["-g", "--global"].includes(arg))).toBe(false);
  expect(run(["-q", "install"]).out).toBe(`ast-grep is already there: ${own}\n`);
  rmSync(join(bin, "npm"));
  rmSync(own);
  expect(run(["-q", "install", "--no-fallback"])).toMatchObject({ code: 2, err: expect.stringContaining("brew install ast-grep") });
});

function zip(files: [string, Buffer][]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [index, [name, data]] of files.entries()) {
    const method = index % 2 ? 8 : 0;
    const body = method ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), body);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test("install from a release archive takes ast-grep, not the sg starter beside it", async () => {
  const real = readFileSync(fake(join(dir, "template", "ast-grep")));
  const starter = Buffer.from(`#!${process.execPath}\nprocess.exit(1);\n`);
  const archive = zip([["sg", starter], ["ast-grep", real]]);
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? "");
    response.end(archive);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address() as { port: number };
    const child = spawn(process.execPath, [helper, "-q", "install", "--method=github"], { cwd: dir, env: env({ NUMARU_AST_GREP_RELEASES: `http://127.0.0.1:${address.port}/download` }) });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    const code = await new Promise((done) => child.on("close", done));
    expect([code, out]).toEqual([0, expect.stringContaining("by github")]);
    expect(asked).toEqual([expect.stringMatching(/^\/download\/0\.45\.0\/app-[a-z0-9_]+-[a-z0-9_-]+\.zip$/)]);
    expect(readFileSync(join(dir, "home", "ast-grep", "bin", "ast-grep"))).toEqual(real);
  } finally {
    server.close();
  }
});

test("the skill names only files that exist here or that ast-grep-skill publishes", () => {
  const texts = new Map([["SKILL.md", readFileSync(join(skill, "SKILL.md"), "utf8")], ...readdirSync(join(skill, "references")).map((name) => [name, readFileSync(join(skill, "references", name), "utf8")] as const)]);
  const all = [...texts.values()].join("\n");
  for (const [, path] of all.matchAll(/LIB\/ast-grep-skill\/([\w./-]+\.md)/g)) expect(upstream).toContain(path!);
  for (const [, path] of all.matchAll(/DIR\/((?:references|scripts)\/[\w.-]+)/g)) expect([path, existsSync(join(skill, path!))]).toEqual([path, true]);
  for (const name of texts.keys()) if (name !== "SKILL.md") expect(texts.get("SKILL.md")).toContain(name);
  for (const name of ["yaml-rules.md", "sgconfig.md", "recipes.md", "patterns.md", "pitfalls.md", "cli.md", "install.md"]) expect(texts.get("SKILL.md")).toContain(name);
  expect(all).not.toMatch(/python3? .*ast_grep_helper\.py (?!<command>)/);
  const library = join(repo, "third-party", "ast-grep");
  expect(readdirSync(join(library, "ast-grep-skill")).sort()).toEqual([...upstream].sort());
  const sources = JSON.parse(readFileSync(join(library, "SOURCES.json"), "utf8"))["ast-grep-skill"];
  expect(sources).toMatchObject({ commit: "3148c69c370a51afb661b9f37879c0bd7cf0cc3b", license: "MIT" });
  expect(readFileSync(join(repo, "NOTICE"), "utf8")).toContain("ast-grep-skill: reference texts");
});
