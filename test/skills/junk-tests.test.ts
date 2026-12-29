import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = fileURLToPath(new URL("../../skills/programming/scripts/", import.meta.url));
let dir = "";
let temp = "";
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-junk-")));
  temp = join(dir, "tmp");
  mkdirSync(temp);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (relative: string, text: string): string => {
  const file = join(dir, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const environment = () => ({ ...process.env, TMPDIR: temp });
function node(script: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync("node", [join(scripts, script), ...args], { cwd: dir, env: environment(), encoding: "utf8", timeout: 60_000 });
  return { status, stdout, stderr };
}

describe("check-test-junk.mjs", () => {
  const found = (...paths: string[]) => {
    const result = node("check-test-junk.mjs", "--json", ...paths);
    const { findings } = JSON.parse(result.stdout) as { findings: { line: number; rule: string }[] };
    return { status: result.status, found: findings.map(({ line, rule }) => `${line} ${rule}`) };
  };
  const of = (name: string, ...lines: string[]) => found(put(name, `${lines.join("\n")}\n`));

  test("JavaScript and TypeScript: every rule names its line", () => {
    expect(
      of(
        "a.test.ts",
        'const page = readFileSync("docs/guide.md", "utf8");',
        'expect(page).toContain("Welcome");',
        'const code = await fs.readFile("src/a.ts", "utf8");',
        "expect(code.includes('export')).toBe(true);",
        "await new Promise((resolve) => setTimeout(resolve, 300));",
        "test.only('x', () => {});",
        "describe.skip('x', () => {});",
        "expect(order.total).toEqual(order.total);",
        "expect(rows.length).toBeGreaterThan(1);",
      ),
    ).toEqual({ status: 1, found: ["2 prose-pin", "4 source-grep", "5 fixed-sleep", "6 focused", "7 skipped", "8 self-compare", "9 lower-bound"] });
  });

  test("assertions of node:assert and reads inside the assertion are seen as well", () => {
    expect(
      of(
        "b.test.mjs",
        'const page = readFileSync(new URL("../README.md", import.meta.url), "utf8");',
        "assert.match(page, /Welcome/);",
        'assert.ok(page.includes("Welcome"));',
        "assert.equal(sum(2), sum(2));",
        "assert.ok(rows.length >= 2);",
        'expect(readFileSync("AGENTS.md", "utf8")).not.toMatch(/old/);',
        "xit('later', () => {});",
      ).found,
    ).toEqual(["2 prose-pin", "3 prose-pin", "4 self-compare", "5 lower-bound", "6 prose-pin", "7 skipped"]);
  });

  test("Python, Go and Rust have their own forms", () => {
    expect(
      of("test_a.py", 'body = Path("SKILL.md").read_text()', 'assert "You are" in body', "time.sleep(1)", "await anyio.sleep(0.2)", "@pytest.mark.skip(reason='later')", "assert total == total", "assert len(pick(rows)) >= 2").found,
    ).toEqual(["2 prose-pin", "3 fixed-sleep", "4 fixed-sleep", "5 skipped", "6 self-compare", "7 lower-bound"]);
    expect(of("a_test.go", "\ttime.Sleep(time.Second)", '\tt.Skip("flaky")', "\tassert.Equal(t, got, got)").found).toEqual(["1 fixed-sleep", "2 skipped", "3 self-compare"]);
    expect(of("lib.rs", "fn run() { std::thread::sleep(PAUSE); }", "#[cfg(test)]", "mod tests {", "#[test]", "#[ignore]", "fn a() { std::thread::sleep(PAUSE);", "assert_eq!(total, total); }", "}").found).toEqual([
      "5 skipped",
      "6 fixed-sleep",
      "7 self-compare",
    ]);
  });

  test("a call compared with the same call is a value compared with itself, in every language", () => {
    expect(of("f.test.ts", "expect(sum(1, 2)).toBe(sum(1, 2));", "assert.deepEqual(sum(1, 2), sum(1, 2), 'same');", "expect(sum(1, 2)).toBe(sum(2, 1));", "assert.equal(sum(1, 2), sum(1, 3));").found).toEqual(["1 self-compare", "2 self-compare"]);
    expect(of("test_f.py", "assert add(1, 2) == add(1, 2)", "self.assertEqual(add(1, 2), add(1, 2))", "assert add(1, 2) == add(1, 2) + 1").found).toEqual(["1 self-compare", "2 self-compare"]);
    expect(of("f_test.go", "\trequire.Equal(t, add(1, 2), add(1, 2))", "\trequire.Equal(t, 3, add(1, 2))").found).toEqual(["1 self-compare"]);
    expect(of("f.rs", "#[cfg(test)]", "assert_eq!(add(1, 2), add(1, 2));", "assert_eq!(add(1, 2), 3);").found).toEqual(["2 self-compare"]);
  });

  test("a line of 100 KB does not hold it up", () => {
    const started = performance.now();
    const pieces = ["expect(a, ", "await sleep(", "assert.equal(a, ", "/* ", "readFile(\"a", "new Promise((a) => ", "'a' "];
    of("g.test.js", ...pieces.map((piece) => piece.repeat(Math.ceil(100_000 / piece.length))));
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("honest tests pass: equality of two files, a tick, a non-empty check, a condition, a comment", () => {
    expect(
      of(
        "c.test.ts",
        'const packed = readFileSync("dist/SKILL.md", "utf8");',
        'expect(packed).toBe(readFileSync("SKILL.md", "utf8"));',
        "await new Promise((resolve) => setTimeout(resolve, 0));",
        "await sleep(/* one turn */ 0 /* no more */);",
        "expect(rows.length).toBeGreaterThan(0);",
        "test.skipIf(windows)('x', () => {});",
        "// test.only('x')",
        'const names = readFileSync("names.csv", "utf8");',
        'expect(names).toContain("Ann");',
        "expect(first(rows)).toBe(first(others));",
      ),
    ).toEqual({ status: 0, found: [] });
    expect(of("test_b.py", "await anyio.sleep(0)", "assert len(rows) > 0", "assert total == other").found).toEqual([]);
  });

  test("a delay counts unless it is a literal zero, wherever the comments stand", () => {
    for (const [delay, counts] of [["PAUSE", true], ["0.5", true], ["0 + 1", true], ["0x10", true], ["/* ms */ PAUSE", true], ["// ms\n0", false], ["0, value", false], [`${"/* c */ ".repeat(40)}0`, false]] as const)
      expect([delay, of("d.test.js", `await Bun.sleep(${delay});`).found]).toEqual([delay, counts ? ["1 fixed-sleep"] : []]);
  });

  test("a waiver names its rule; another rule on that line is still reported", () => {
    expect(of("e.test.ts", "await sleep(50); // test-junk-ok: fixed-sleep the debounce is tested").found).toEqual([]);
    expect(of("e.test.ts", "await sleep(50); // test-junk-ok: skipped wrong rule").found).toEqual(["1 fixed-sleep"]);
  });

  test("folders are walked for test files only, without what others wrote", () => {
    put("src/a.ts", "await sleep(50);\n");
    put("node_modules/x/a.test.js", "test.only('x', () => {});\n");
    put("src/plain.rs", "fn run() { std::thread::sleep(PAUSE); }\n");
    put("src/a.test.ts", "test('x', () => {});\n");
    const result = node("check-test-junk.mjs", dir);
    expect([result.status, result.stdout]).toEqual([0, "0 finding(s) in 1 test file(s).\n"]);
  });

  test("a wrong call exits 2: no path, a missing path, nothing that is a test", () => {
    const source = put("src/a.ts", "export {};\n");
    expect([node("check-test-junk.mjs").status, node("check-test-junk.mjs", join(dir, "none")).status, node("check-test-junk.mjs", source).status]).toEqual([2, 2, 2]);
  });
});

describe("mutation-proof.mjs", () => {
  const SOURCE = "export const add = (a, b) => a + b;\n";
  let source = "";
  beforeEach(() => {
    source = put("add.mjs", SOURCE);
    put("sees.mjs", 'import { add } from "./add.mjs";\nif (add(1, 2) !== 3) { console.log("got " + add(1, 2)); process.exit(1); }\n');
    put("blind.mjs", 'import { add } from "./add.mjs";\nif (add(1, 2) !== add(1, 2)) process.exit(1);\n');
  });
  const prove = (...args: string[]) => node("mutation-proof.mjs", "--file", "add.mjs", ...args);
  const minus = ["--find", "a + b", "--replace", "a - b"];
  const leftovers = () => readdirSync(temp);

  test("the test that notices is red, the blind one green, and the file is back", () => {
    chmodSync(source, 0o755);
    const result = prove(...minus, "--test", "candidate=node blind.mjs", "--test", "keeper=node sees.mjs", "--json");
    expect(result.status).toBe(0);
    const proof = JSON.parse(result.stdout) as { results: { label: string; verdict: string; tail: string }[] };
    expect(proof.results.map(({ label, verdict, tail }) => [label, verdict, tail])).toEqual([
      ["candidate", "green", ""],
      ["keeper", "red", "got -1"],
    ]);
    expect([readFileSync(source, "utf8"), statSync(source).mode & 0o777, leftovers()]).toEqual([SOURCE, 0o755, []]);
  });

  test("bytes that are no text survive, and quotes keep words together", () => {
    writeFileSync(source, Buffer.concat([Buffer.from(`${SOURCE}// `), Buffer.from([0xff, 0xfe, 0x0a])]));
    const before = readFileSync(source);
    put("two words.mjs", readFileSync(join(dir, "sees.mjs"), "utf8"));
    const result = prove(...minus, "--test", "keeper=node 'two words.mjs'");
    expect([result.status, result.stdout.split("\n")[0]]).toEqual([0, "keeper: red (exit 1)"]);
    expect(readFileSync(source).equals(before)).toBe(true);
  });

  test("no proof without firm ground: a place that is not unique, a test that is red before, a command that is missing", () => {
    put("red.mjs", "process.exit(1);\n");
    const outcomes = [
      prove("--find", "a", "--replace", "c", "--test", "x=node sees.mjs"),
      prove("--find", "nowhere", "--replace", "c", "--test", "x=node sees.mjs"),
      prove(...minus, "--test", "x=node red.mjs"),
      prove(...minus, "--test", "x=no-such-program-here"),
    ];
    expect(outcomes.map(({ status, stderr }) => [status, /occurs \d+ times|red without any change|does not start/.exec(stderr)?.[0]])).toEqual([
      [1, "occurs 3 times"],
      [1, "occurs 0 times"],
      [1, "red without any change"],
      [1, "does not start"],
    ]);
    expect([readFileSync(source, "utf8"), leftovers()]).toEqual([SOURCE, []]);
  });

  test("a wrong call exits 2 and touches nothing", () => {
    const calls = [[], minus, ["--find", "a + b", "--test", "x=node sees.mjs"], ["--find", "", "--replace", "x", "--test", "x=node sees.mjs"], ["--find", "a + b", "--replace", "a + b", "--test", "x=node sees.mjs"], [...minus, "--test", "node sees.mjs"], [...minus, "--test", "x=node sees.mjs", "--timeout", "soon"]];
    expect(calls.map((args) => prove(...args).status)).toEqual(calls.map(() => 2));
    expect(readFileSync(source, "utf8")).toBe(SOURCE);
  });

  test("a test that hangs on the broken file is ended with everything it started", () => {
    put("hangs.mjs", `import { spawn } from "node:child_process";\nimport { writeFileSync } from "node:fs";\nimport { add } from "./add.mjs";\nif (add(1, 2) !== 3) { const child = spawn("sleep", ["600"], { stdio: "inherit" }); writeFileSync("pid", String(child.pid)); setInterval(() => {}, 1000); }\n`);
    const result = prove(...minus, "--test", "x=node hangs.mjs", "--timeout", "2");
    expect([result.status, result.stdout.split("\n")[0]]).toEqual([0, "x: red (still running after 2 s)"]);
    expect(isAlive(Number(readFileSync(join(dir, "pid"), "utf8")))).toBe(false);
    expect(readFileSync(source, "utf8")).toBe(SOURCE);
  });

  test("Python runs the broken file, and no compiled copy of it is left for later runs", () => {
    put("price.py", "def add(a, b):\n    return a + b\n");
    put("check.py", "import price\nraise SystemExit(price.add(1, 2) != 3)\n");
    const compiled = join(dir, "compiled");
    const env = { ...environment(), PYTHONPYCACHEPREFIX: compiled, PYTHONDONTWRITEBYTECODE: "" };
    const result = spawnSync("node", [join(scripts, "mutation-proof.mjs"), "--file", "price.py", ...minus, "--test", "x=python3 check.py"], { cwd: dir, env, encoding: "utf8" });
    expect(result.stdout.split("\n")[0]).toBe("x: red (exit 1)");
    expect([existsSync(compiled), existsSync(join(dir, "__pycache__"))]).toEqual([false, false]);
    expect(spawnSync("python3", ["check.py"], { cwd: dir, env }).status).toBe(0);
    expect(existsSync(compiled)).toBe(true);
  });

  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  async function until(what: () => boolean) {
    for (const end = Date.now() + 20_000; !what(); await Bun.sleep(20)) if (Date.now() > end) throw new Error("waited 20 s in vain");
  }
  /** A run that stays in the broken state until it is stopped. */
  async function brokenRun() {
    put("waits.mjs", 'import { writeFileSync } from "node:fs";\nimport { add } from "./add.mjs";\nif (add(1, 2) !== 3) { writeFileSync("pid", String(process.pid)); setInterval(() => {}, 1000); }\n');
    const child = spawn("node", [join(scripts, "mutation-proof.mjs"), "--file", "add.mjs", ...minus, "--test", "x=node waits.mjs"], { cwd: dir, env: environment(), stdio: "ignore" });
    const ended = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
    await until(() => existsSync(join(dir, "pid")) && readFileSync(join(dir, "pid"), "utf8") !== "");
    expect(readFileSync(source, "utf8")).toContain("a - b");
    return { child, ended, test: Number(readFileSync(join(dir, "pid"), "utf8")) };
  }

  test.each([["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const)("%s puts the file back, ends the test and exits %d", async (signal, code) => {
    const { child, ended, test: pid } = await brokenRun();
    child.kill(signal);
    expect(await ended).toBe(code);
    expect([readFileSync(source, "utf8"), leftovers()]).toEqual([SOURCE, []]);
    await until(() => !isAlive(pid));
  });

  test("after SIGKILL the next call puts the file back; while a run is at work it is refused", async () => {
    const { child, ended, test: pid } = await brokenRun();
    const meanwhile = prove("--restore");
    expect([meanwhile.status, meanwhile.stderr.includes("another proof is at work")]).toEqual([1, true]);
    child.kill("SIGKILL");
    await ended;
    process.kill(pid, "SIGKILL");
    expect(readFileSync(source, "utf8")).toContain("a - b");
    const restored = prove("--restore");
    expect([restored.status, restored.stderr.includes("had left broken"), readFileSync(source, "utf8"), leftovers()]).toEqual([0, true, SOURCE, []]);
    expect(prove("--restore").stdout).toContain("nothing to put back");
  });

  test("after SIGKILL a file that was edited since is left alone", async () => {
    const { child, ended, test: pid } = await brokenRun();
    child.kill("SIGKILL");
    await ended;
    process.kill(pid, "SIGKILL");
    writeFileSync(source, "export const add = 1;\n");
    const refused = prove("--restore");
    expect([refused.status, refused.stderr.includes("was changed after"), readFileSync(source, "utf8")]).toEqual([1, true, "export const add = 1;\n"]);
  });

  test("what somebody else wrote into the broken file is kept beside it", () => {
    put("writes.mjs", 'import { writeFileSync } from "node:fs";\nimport { add } from "./add.mjs";\nif (add(1, 2) !== 3) writeFileSync("add.mjs", "// mine\\n");\n');
    const result = prove(...minus, "--test", "x=node writes.mjs");
    const kept = / is in (\S+)$/m.exec(result.stderr)?.[1] ?? "";
    expect([result.status, readFileSync(source, "utf8"), readFileSync(kept, "utf8")]).toEqual([1, SOURCE, "// mine\n"]);
  });
});

describe("the size rule of the language checkers", () => {
  const checkers = [
    ["check-go.mjs", "go", (index: number) => `var v${index} = ${index}`, "package store"],
    ["check-rust.mjs", "rs", (index: number) => `pub const V${index}: u32 = ${index};`, "use std::fmt;"],
  ] as const;
  const file = (extension: string, head: string, line: (index: number) => string, count: number) => put(`big.${extension}`, [head, ...Array.from({ length: count - 1 }, (_, index) => line(index)), "", "// a comment", "/* and", "one more */", ""].join("\n"));

  test.each(checkers)("%s: 250 lines of code pass, 251 do not, a marker needs its reason", (script, extension, line, head) => {
    expect(node(script, file(extension, head, line, 250)).stderr).toBe("");
    const over = node(script, file(extension, head, line, 251));
    expect([over.status, over.stderr.includes(",line=1::[oversized-file] 251 lines of code")]).toEqual([1, true]);
    expect(node(script, file(extension, `// allow: SIZE_OK — one table\n${head}`, line, 251)).status).toBe(0);
    expect(node(script, file(extension, `// allow: SIZE_OK\n${head}`, line, 251)).status).toBe(1);
    expect(node(script, file(extension, `${"\n".repeat(10)}// allow: SIZE_OK — too far down\n${head}`, line, 251)).status).toBe(1);
  });

  test("comment signs inside strings and patterns are code, a block comment is not", async () => {
    const { pureLines } = (await import(join(scripts, "file-size.mjs"))) as { pureLines: (text: string, options?: object) => number };
    const script = { regex: true };
    expect(pureLines('const glob = "src/**/*.ts";\nconst next = 1;\n', script)).toBe(2);
    expect(pureLines('const quote = "\\"/*";\nconst next = 1;\n', script)).toBe(2);
    expect(pureLines("const text = `\n/* kept\n\n// kept`;\n// gone\n", script)).toBe(3);
    expect(pureLines("const tick = /[`]/;\n// gone\nconst half = total / 2; // `\n/* gone\ngone */ const next = 1;\n", script)).toBe(3);
    expect(pureLines("fn a<'a>(x: &'a str) {}\n/* gone\n*/\n", { multiline: "" })).toBe(1);
  });
});
