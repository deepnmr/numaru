import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const skill = fileURLToPath(new URL("../../skills/data-scientist/", import.meta.url));
const scripts = join(skill, "scripts");
const texts = new Map([["SKILL.md", readFileSync(join(skill, "SKILL.md"), "utf8")], ...readdirSync(join(skill, "references")).map((name) => [name, readFileSync(join(skill, "references", name), "utf8")] as const)]);

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-data-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(command: string, args: string[], options: { input?: string; env?: Record<string, string> } = {}) {
  const done = spawnSync(command, args, { encoding: "utf8", cwd: dir, input: options.input ?? "", env: { ...process.env, ...options.env } });
  return { code: done.status, out: done.stdout, err: done.stderr };
}
function executable(name: string, body: string) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
  return bin;
}
const node = Bun.which("node") ?? "node";
const cells = (...sources: string[]) => sources.map((source) => `${source}\n%%\n`).join("");

test("every reference and script the skill names is there, and each one is named", () => {
  const all = [...texts.values()].join("\n");
  for (const [name, text] of texts) {
    for (const [, path] of text.matchAll(/`(?:references\/)?([a-z-]+\.md)`/g)) expect([name, path, texts.has(path!)]).toEqual([name, path, true]);
    for (const [, path] of text.matchAll(/DIR\/scripts\/([\w.-]+)/g)) expect([name, path, existsSync(join(scripts, path!))]).toEqual([name, path, true]);
  }
  for (const name of texts.keys()) if (name !== "SKILL.md") expect(texts.get("SKILL.md")).toContain(`references/${name}`);
  for (const name of readdirSync(scripts)) expect(all).toContain(`DIR/scripts/${name}`);
});

test("the Python kernel keeps its namespace, prints the last value, and survives an error", () => {
  const site = join(dir, "site");
  mkdirSync(site);
  writeFileSync(join(site, "helper.py"), "ANSWER = 41\n");
  const done = run("python3", [join(scripts, "kernel.py"), "--site", site], {
    input: cells("import helper\ntotal = helper.ANSWER + 1", "total", "rows = [1, 2]\nprint(len(rows))\nNone", "x = 1\nrows[5]", "def (", "total * 2").replace(/%%\n$/, "%%\r\n"),
  });
  expect(done.code).toBe(0);
  const lines = done.out.trimEnd().split("\n");
  expect(lines[0]).toMatch(/^%%ready python 3\.\d+/);
  expect(done.out).toMatch(/%%done 1 ok [\d.]+s\n42\n%%done 2 ok/);
  expect(done.out).toMatch(/%%done 2 ok [\d.]+s\n2\n%%done 3 ok/);
  expect(done.out).toContain('File "<cell 4>", line 2');
  expect(done.out).toContain("IndexError");
  expect(done.out).not.toContain("kernel.py");
  expect(done.out).toMatch(/%%done 4 error [\d.]+s\n/);
  expect(done.out).toContain("SyntaxError");
  expect(done.out).toMatch(/%%done 5 error/);
  expect(lines.slice(-2)).toEqual(["84", expect.stringMatching(/^%%done 6 ok [\d.]+s$/)]);
});

test("the JavaScript kernel awaits, keeps globalThis, prints what a cell returns, and survives an error", () => {
  const done = run(node, [join(scripts, "kernel.mjs")], {
    input: cells("globalThis.rows = await Promise.resolve([1n, 2n]);", "return rows.map(Number)", "throw new Error('broken on purpose')", "return rows.length"),
  });
  expect(done.code).toBe(0);
  const lines = done.out.trimEnd().split("\n");
  expect(lines[0]).toMatch(/^%%ready node v\d+/);
  expect(lines[1]).toMatch(/^%%done 1 ok /);
  expect(lines.slice(2, 4)).toEqual(["[ 1, 2 ]", expect.stringMatching(/^%%done 2 ok /)]);
  expect(done.out).toContain("Error: broken on purpose");
  expect(done.out).toMatch(/%%done 3 error/);
  expect(lines.slice(-2)).toEqual(["2", expect.stringMatching(/^%%done 4 ok /)]);
});

test("deps installs once into its own cache, with uv or else pip, and prints only the path", () => {
  const cache = join(dir, "cache");
  const log = join(dir, "calls.log");
  const fakePython = `if [ "$1" = -c ]; then printf 'cp399\\nduckdb\\n'; exit 0; fi\necho "python $*" >> ${log}\n[ "$1" = -m ] || exit 3\nwhile [ "$1" != --target ]; do shift; done; shift; site=$1; shift; for p in "$@"; do /bin/mkdir -p "$site/$p"; done`;
  executable("python9", fakePython);
  const bin = executable("uv", `[ "$1" = --version ] && { echo 'uv 9.9.9'; exit 0; }\necho "uv $*" >> ${log}\nwhile [ "$1" != --target ]; do shift; done; shift; site=$1; shift; for p in "$@"; do /bin/mkdir -p "$site/$p"; done`);
  const env = { PATH: bin, NUMARU_DATA_CACHE: cache };
  const first = run(node, [join(scripts, "deps.mjs"), "py", "python9"], { env });
  expect([first.code, first.out]).toEqual([0, `${join(cache, "py-cp399")}\n`]);
  expect(readFileSync(log, "utf8")).toBe(`uv pip install --python python9 --target ${join(cache, "py-cp399")} polars pyarrow duckdb\n`);
  expect(run(node, [join(scripts, "deps.mjs"), "py", "python9"], { env }).out).toBe(`${join(cache, "py-cp399")}\n`);
  expect(readFileSync(log, "utf8").split("\n")).toHaveLength(2);

  rmSync(join(bin, "uv"));
  rmSync(log);
  const other = join(dir, "cache-pip");
  const pip = run(node, [join(scripts, "deps.mjs"), "py", "python9"], { env: { PATH: bin, NUMARU_DATA_CACHE: other } });
  expect(pip.out).toBe(`${join(other, "py-cp399")}\n`);
  expect(readFileSync(log, "utf8")).toContain(`python -m pip install --quiet --disable-pip-version-check --target ${join(other, "py-cp399")} polars pyarrow duckdb`);

  executable("npm", `[ "$1" = --version ] && exit 0\nm="$3/node_modules/@duckdb/node-api"; /bin/mkdir -p "$m/lib"; echo '{"name":"@duckdb/node-api","main":"lib/index.js"}' > "$m/package.json"; echo 'module.exports = {}' > "$m/lib/index.js"`);
  const js = run(node, [join(scripts, "deps.mjs"), "js"], { env });
  expect([js.code, js.out]).toEqual([0, `${join(cache, "js", "node_modules", "@duckdb", "node-api", "lib", "index.js")}\n`]);
  expect(run(node, [join(scripts, "deps.mjs"), "nothing"], { env }).code).toBe(1);
  expect(run(node, [join(scripts, "deps.mjs"), "py", "no-such-python"], { env }).err).toContain("not a working python");
});

test("probe sizes the files against free memory and refuses unknown formats", () => {
  writeFileSync(join(dir, "small.csv"), "a,b\n1,2\n".repeat(1000));
  writeFileSync(join(dir, "book.xlsx"), "x");
  const report = JSON.parse(run(node, [join(scripts, "probe.mjs"), "small.csv", "book.xlsx", "gone.parquet"]).out);
  expect(report.freeMemoryGib).toBeGreaterThan(0);
  expect(report.quarterOfFreeGib).toBeCloseTo(report.freeMemoryGib / 4, 1);
  expect(report.cores).toBeGreaterThan(0);
  const [small, book, gone] = report.files;
  expect(small).toMatchObject({ file: "small.csv", placement: "memory" });
  expect(small.loadedMib[1]).toBeCloseTo(small.mib * 5, 1);
  expect(book.placement).toContain("CSV or Parquet");
  expect(gone.error).toBe("ENOENT");
  expect(report.duckdbWhenStreaming).toMatch(/^SET memory_limit = '\d+GB'; SET temp_directory = '.+';$/);
});

test("uv.mjs reports what is there and installs nothing", () => {
  const bin = executable("uv", "echo 'uv 0.9.0'");
  expect(JSON.parse(run(node, [join(scripts, "uv.mjs")], { env: { PATH: bin, HOME: dir } }).out)).toMatchObject({ found: true, version: "uv 0.9.0", onPath: true, install: [], upgrade: "uv self update" });
  const missing = JSON.parse(run(node, [join(scripts, "uv.mjs")], { env: { PATH: join(dir, "empty"), HOME: dir } }).out);
  expect(missing).toMatchObject({ found: false, version: null, upgrade: null });
  expect(missing.install[0]).toContain("astral.sh/uv/install");
  expect(readdirSync(dir).toSorted()).toEqual(["bin"]);
});

test("quick-query explains what it cannot read before it needs any package", () => {
  const query = (...args: string[]) => run("python3", [join(scripts, "quick-query.py"), ...args]);
  expect(query("absent.csv").err).toContain("no such file");
  writeFileSync(join(dir, "book.xlsx"), "x");
  const excel = query("book.xlsx");
  expect([excel.code, excel.err]).toEqual([1, expect.stringContaining("export Excel")]);
  const site = join(dir, "site");
  mkdirSync(site);
  writeFileSync(join(site, "duckdb.py"), "raise ImportError('not here', name='duckdb')\n");
  writeFileSync(join(dir, "data.csv"), "a\n1\n");
  const missing = query("--site", site, "data.csv", "SELECT 1");
  expect([missing.code, missing.err]).toEqual([1, expect.stringContaining("duckdb is missing")]);
  expect(query("--help").out).toContain("--filter");
});
