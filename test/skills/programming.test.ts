import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const skill = join(repo, "skills", "programming");
const scripts = join(skill, "scripts");
const references = join(skill, "references");
const ownTypescript = dirname(createRequire(import.meta.url).resolve("typescript/package.json"));

type Run = { status: number | null; stdout: string; stderr: string };
type Options = { cwd?: string; env?: Record<string, string | undefined> };

function run(command: string, args: string[], options: Options = {}): Run {
  const result = spawnSync(command, args, { cwd: options.cwd ?? repo, env: options.env ?? process.env, encoding: "utf8", timeout: 60_000 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}
/** The scripts are node scripts; `process.execPath` is bun inside `bun test`, so find node once. */
const nodePath = (() => {
  const found = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" });
  if (found.status !== 0) throw new Error("the programming skill tests need `node` on PATH");
  return found.stdout.trim();
})();
const node = (script: string, args: string[], options: Options = {}) => run(nodePath, [join(scripts, script), ...args], options);

/** Walks plain parsed data (TOML, YAML, JSON) by keys. */
const at = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((current, key) => (current as Record<string, unknown> | undefined)?.[key], value);
const parseToml = (file: string): unknown => Bun.TOML.parse(readFileSync(file, "utf8"));
const parseJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

let pythonCache: string | undefined;
/** The first interpreter of 3.10 or newer; the Python checker needs `ast.Match` and dataclass slots. */
function python(): string {
  if (pythonCache !== undefined) return pythonCache;
  const candidates = ["python3.13", "python3.12", "python3.11", "python3.10", "python3"];
  for (const candidate of candidates) {
    const probe = run(candidate, ["-c", "import sys; print(sys.version_info >= (3, 10))"]);
    if (probe.status === 0 && probe.stdout.trim() === "True") {
      pythonCache = candidate;
      return candidate;
    }
  }
  throw new Error(`no Python 3.10+ interpreter found (tried ${candidates.join(", ")}); install one to test check-python.py`);
}

let dir = "";
const put = (relative: string, text: string): string => {
  const file = join(dir, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};

describe("scripts", () => {
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-programming-")));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe("check-python.py", () => {
    const check = (...paths: string[]) => run(python(), [join(scripts, "check-python.py"), ...paths]);
    const bad: Array<[string, string]> = [
      ["cast-any", "from typing import Any, cast\nvalue = cast(Any, 1)\n"],
      ["type-ignore", "count: int = 'x'  # type: ignore\n"],
      ["pyright-ignore", "count: int = 'x'  # pyright: ignore[reportAssignmentType]\n"],
      ["bare-except", "try:\n    pass\nexcept:\n    raise\n"],
      ["silent-except", "try:\n    pass\nexcept OSError:\n    pass\n"],
      ["no-asyncio", "import asyncio\n"],
      ["no-pandas", "from pandas import DataFrame\n"],
      ["mutable-dataclass", "from dataclasses import dataclass\n@dataclass(slots=True)\nclass Order:\n    total: int\n"],
      ["missing-slots", "from dataclasses import dataclass\n@dataclass(frozen=True)\nclass Order:\n    total: int\n"],
      ["raw-dict-return", "def invoice() -> dict:\n    return {}\n"],
      ["missing-assert-never", "def kind(code: int) -> str:\n    match code:\n        case 1:\n            return 'one'\n        case _:\n            return 'other'\n"],
      ["generic-exception", "def pay(amount: int) -> None:\n    raise ValueError(f'bad amount {amount}')\n"],
      ["no-object", "def store(item: object) -> None:\n    return None\n"],
      ["if-elif-on-variant", "def size(item: int | str) -> int:\n    if isinstance(item, int):\n        return item\n    elif isinstance(item, str):\n        return len(item)\n    return 0\n"],
      ["oversized-module", Array.from({ length: 251 }, (_, index) => `line_${index} = ${index}\n`).join("")],
      ["broad-except", "try:\n    pass\nexcept Exception:\n    raise\n"],
      ["syntax-error", "def broken(:\n"],
    ];

    test("a clean file passes with exit 0", () => {
      const result = check(put("clean.py", "from dataclasses import dataclass\n\n\n@dataclass(frozen=True, slots=True)\nclass Invoice:\n    total: int\n"));
      expect(result.stdout).toContain("no violations in 1 file(s)");
      expect(result.status).toBe(0);
    });

    test.each(bad)("the %s rule fires on a minimal bad file", (rule, source) => {
      const file = put("bad.py", source);
      const result = check(file);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(new RegExp(`^${file.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\d+:\\d+: \\[${rule}\\] `, "m"));
      expect(result.stderr).toContain("violation(s) in 1 file(s)");
    });

    const waived: Array<[string, string]> = [
      ["no-asyncio", "import asyncio  # noqa: ANYIO_OK\n"],
      ["no-pandas", "import pandas  # noqa: PANDAS_OK\n"],
      ["mutable-dataclass", "from dataclasses import dataclass\n@dataclass(slots=True)  # noqa: MUTABLE_OK\nclass Order:\n    total: int\n"],
      ["missing-slots", "from dataclasses import dataclass\n@dataclass(frozen=True)  # noqa: SLOTS_OK\nclass Order:\n    total: int\n"],
      ["raw-dict-return", "def invoice() -> dict:  # noqa: DICT_OK\n    return {}\n"],
      ["missing-assert-never", "def kind(code: int) -> str:\n    match code:  # noqa: MATCH_OK\n        case _:\n            return 'other'\n"],
      ["generic-exception", "def pay() -> None:\n    raise ValueError('bad')  # noqa: GENERIC_ERR_OK\n"],
      ["no-object", "def store(item: object) -> None:  # noqa: OBJECT_OK\n    return None\n"],
      ["if-elif-on-variant", "def size(item: int | str) -> int:\n    if isinstance(item, int):  # noqa: IF_VARIANT_OK\n        return item\n    elif isinstance(item, str):\n        return len(item)\n    return 0\n"],
      ["oversized-module", `# noqa: SIZE_OK  — generated table\n${Array.from({ length: 300 }, (_, index) => `line_${index} = ${index}\n`).join("")}`],
      ["broad-except", "try:\n    pass\nexcept Exception:  # noqa: BROAD_EXCEPT_OK\n    raise\n"],
    ];

    test.each(waived)("the waiver of %s suppresses it", (_rule, source) => {
      const result = check(put("waived.py", source));
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    test("a closed match, frozen slotted dataclasses and suppression text inside strings pass", () => {
      const source = [
        "from dataclasses import dataclass",
        "from typing import assert_never",
        "",
        "NOTE = '# type: ignore is only text here'",
        "",
        "@dataclass(frozen=True, slots=True)",
        "class Refund:",
        "    amount: int",
        "",
        "def label(code: int) -> str:",
        "    match code:",
        "        case 1:",
        "            return 'one'",
        "        case _ as other:",
        "            assert_never(other)",
        "",
      ].join("\n");
      const result = check(put("closed.py", source));
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    test("folders are walked, skipped folders are left out, and a folder without .py exits 0", () => {
      put("pkg/good.py", "VALUE = 1\n");
      put("pkg/.venv/lib/bad.py", "import asyncio\n");
      put("pkg/node_modules/x/bad.py", "import pandas\n");
      const walked = check(join(dir, "pkg"));
      expect(walked.stdout).toContain("no violations in 1 file(s)");
      expect(walked.status).toBe(0);
      mkdirSync(join(dir, "empty"));
      expect(check(join(dir, "empty")).status).toBe(0);
    });

    test("the entry point the README shows as good passes the checker", () => {
      const readme = readFileSync(join(references, "python", "README.md"), "utf8");
      const example = /# GOOD: the top-level boundary[^]*?(?=```)/.exec(readme)![0];
      const result = check(put("entry.py", example));
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    test("no arguments and a missing path exit 2", () => {
      expect(check().status).toBe(2);
      const missing = check(join(dir, "absent.py"));
      expect(missing.status).toBe(2);
      expect(missing.stderr).toContain("absent.py");
    });

    test("the checker passes its own rules", () => {
      const result = check(join(scripts, "check-python.py"));
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });
  });

  describe("check-rust.mjs", () => {
    const check = (relative: string, source: string) => node("check-rust.mjs", [put(relative, source)]);
    const bad: Array<[string, string]> = [
      ["unwrap", "pub fn first(v: &[u8]) -> u8 {\n    *v.first().unwrap()\n}\n"],
      ["expect", 'pub fn first(v: &[u8]) -> u8 {\n    *v.first().expect("one")\n}\n'],
      ["placeholder-macro", "pub fn later() {\n    todo!()\n}\n"],
      ["box-dyn-error", "pub fn load() -> Result<(), Box<dyn Error>> {\n    Ok(())\n}\n"],
      ["lib-panic", 'pub fn stop() {\n    panic!("no");\n}\n'],
      ["discarded-result", 'pub fn cleanup() {\n    let _ = remove("x");\n}\n'],
      ["blocking-in-async", "pub async fn wait(\n    ms: u64,\n) {\n    std::thread::sleep(std::time::Duration::from_millis(ms));\n}\n"],
      ["unsafe-no-safety-comment", "pub fn read(p: *const u8) -> u8 {\n    unsafe { *p }\n}\n"],
      ["allow-attribute", "#[allow(clippy::too_many_lines)]\npub fn big() {}\n"],
      ["expect-without-reason", "#[expect(clippy::too_many_lines)]\npub fn big() {}\n"],
      ["narrowing-as-cast", "pub fn small() -> u8 {\n    300_u64 as u8\n}\n"],
    ];

    test("a clean file passes with exit 0", () => {
      const result = check("src/clean.rs", "pub fn port(raw: &str) -> Option<u16> {\n    raw.parse().ok()\n}\n");
      expect(result.stdout).toContain("passed for 1 file(s)");
      expect(result.status).toBe(0);
    });

    test.each(bad)("the %s rule fires on a minimal bad file", (rule, source) => {
      const result = check("src/lib.rs", source);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`::error file=${join(dir, "src", "lib.rs")},line=`);
      expect(result.stderr).toContain(`::[${rule}] `);
      expect(result.stderr).toContain("cargo clippy --all-targets --all-features -- -D warnings");
      expect(result.stderr).toContain("cargo deny check");
    });

    const waived: Array<[string, string, string]> = [
      ["unwrap", "src/lib.rs", 'pub fn port() -> u16 {\n    #[expect(clippy::unwrap_used, reason = "literal")]\n    "80".parse().unwrap()\n}\n'],
      ["expect", "src/lib.rs", 'pub fn port() -> u16 {\n    #[expect(clippy::expect_used, reason = "literal")]\n    "80".parse().expect("valid")\n}\n'],
      ["discarded-result", "src/lib.rs", 'pub fn cleanup() {\n    #[expect(clippy::let_underscore_must_use, reason = "best effort")]\n    let _ = remove("x");\n}\n'],
      ["unsafe-no-safety-comment", "src/lib.rs", "pub fn read(p: *const u8) -> u8 {\n    // SAFETY: the caller hands in a valid pointer.\n    unsafe { *p }\n}\n"],
      ["expect-without-reason", "src/lib.rs", '#[expect(\n    clippy::too_many_lines,\n    reason = "one table"\n)]\npub fn big() {}\n'],
      ["lib-panic", "src/main.rs", 'fn main() {\n    panic!("no");\n}\n'],
      ["test path", "tests/flow.rs", '#[test]\nfn flow() {\n    let total: Option<u8> = Some(1);\n    total.unwrap();\n    panic!("x");\n}\n'],
      ["cfg(test) block", "src/lib.rs", "pub fn one() -> u8 {\n    1\n}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn one() {\n        Some(1).unwrap();\n    }\n}\n"],
      ["blocking call after an async fn", "src/lib.rs", "pub async fn ready() {}\n\npub fn wait(ms: u64) {\n    std::thread::sleep(std::time::Duration::from_millis(ms));\n}\n"],
    ];

    test.each(waived)("the exemption for %s passes", (_case, relative, source) => {
      const result = check(relative, source);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    test("code after a #[cfg(test)] block is checked again", () => {
      const result = check("src/lib.rs", "#[cfg(test)]\nmod tests {\n    fn t() {}\n}\n\npub fn first(v: &[u8]) -> u8 {\n    *v.first().unwrap()\n}\n");
      expect(result.stderr).toContain(",line=7::[unwrap]");
    });

    test("no arguments exit 2, and paths that are not .rs files are skipped", () => {
      expect(node("check-rust.mjs", []).status).toBe(2);
      const skipped = node("check-rust.mjs", [join(dir, "absent.rs"), put("notes.txt", "x.unwrap()\n")]);
      expect(skipped.status).toBe(0);
    });
  });

  describe("check-go.mjs", () => {
    const check = (relative: string, source: string) => node("check-go.mjs", [put(relative, source)]);
    const library = (body: string) => `package store\n\nfunc run() {\n${body}\n}\n`;
    const bad: Array<[string, string]> = [
      ["silent-err", library("\t_ = err")],
      ["panic-in-lib", library('\tpanic("no")')],
      ["log-fatal-in-lib", library('\tlog.Fatalf("no %d", 1)')],
      ["no-init-func", "package store\n\nfunc init() {\n}\n"],
      ["time-sleep", library("\ttime.Sleep(time.Second)")],
      ["ctx-background-in-lib", library("\tctx := context.Background()")],
      ["old-interface-empty", "package store\n\nvar cache map[string]interface{}\n"],
      ["fmt-print-in-lib", library('\tfmt.Println("hi")')],
      ["nolint-no-reason", library("\tcall() //nolint:errcheck")],
      ["todo-no-owner", library("\t// TODO: retry")],
    ];

    test("a clean file passes with exit 0", () => {
      const result = check("store/store.go", "package store\n\nfunc Total(a, b int) int {\n\treturn a + b\n}\n");
      expect(result.stdout).toContain("passed for 1 file(s)");
      expect(result.status).toBe(0);
    });

    test.each(bad)("the %s rule fires on a minimal bad file", (rule, source) => {
      const result = check("store/store.go", source);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`::error file=${join(dir, "store", "store.go")},line=`);
      expect(result.stderr).toContain(`::[${rule}] `);
      expect(result.stderr).toContain("golangci-lint run --timeout 5m ./...");
      expect(result.stderr).toContain("go test -race -shuffle=on -count=1 ./...");
    });

    const waived: Array<[string, string, string]> = [
      ["no-excuse-ok marker", "store/store.go", library('\tpanic("no") // no-excuse-ok: invariant broken beyond repair')],
      ["package main", "cmd/main.go", 'package main\n\nfunc main() {\n\tctx := context.Background()\n\tfmt.Println("hi")\n\tlog.Fatal(run(ctx))\n\tpanic("x")\n}\n'],
      ["_test.go file", "store/store_test.go", library('\t_ = err\n\ttime.Sleep(1)\n\tpanic("x")\n\tfmt.Printf("x")')],
      ["generated suffix", "store/api.pb.go", library("\tvar x interface{}")],
      ["generated marker", "store/gen.go", "// Code generated by sqlc. DO NOT EDIT.\npackage store\n\nvar x interface{}\n"],
      ["nolint with reason", "store/store.go", library("\tcall() //nolint:errcheck // best effort close")],
      ["TODO with owner", "store/store.go", library("\t// TODO(@ana): retry (#12)")],
    ];

    test.each(waived)("the exemption for %s passes", (_case, relative, source) => {
      const result = check(relative, source);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    test("init() is reported even in tests and in package main", () => {
      expect(check("cmd/main.go", "package main\n\nfunc init() {\n}\n").stderr).toContain("[no-init-func]");
      expect(check("store/x_test.go", "package store\n\nfunc init() {\n}\n").stderr).toContain("[no-init-func]");
    });

    test("no arguments exit 2, and paths that are not .go files are skipped", () => {
      expect(node("check-go.mjs", []).status).toBe(2);
      expect(node("check-go.mjs", [join(dir, "absent.go"), put("notes.txt", "panic(1)\n")]).status).toBe(0);
    });
  });

  describe("check-typescript.mjs", () => {
    let caller = "";
    beforeEach(() => {
      caller = join(dir, "caller");
      mkdirSync(join(caller, "node_modules"), { recursive: true });
      symlinkSync(ownTypescript, join(caller, "node_modules", "typescript"), "junction");
    });
    const check = (name: string, source: string) => node("check-typescript.mjs", [put(join("caller", name), source)], { cwd: caller });
    const bad: Array<[string, string]> = [
      ["no-any-assertion", "declare const raw: string;\nexport const order = raw as any;\n"],
      ["no-unknown-assertion", "declare const raw: string;\nexport const order = raw as unknown;\n"],
      ["no-ts-ignore", "// @ts-ignore\nexport const total: number = 'x';\n"],
      ["no-ts-expect-error", "// @ts-expect-error\nexport const total: number = 'x';\n"],
      ["no-enum", "export enum Status {\n  Paid,\n}\n"],
      ["no-non-null-assertion", "declare const due: Date | undefined;\nexport const when = due!;\n"],
      ["no-throw-literal", "export function pay(): never {\n  throw 'no funds';\n}\n"],
      ["no-mutable-export", "export let total = 0;\n"],
      ["no-any-annotation", "export function pay(amount: any): void {\n  void amount;\n}\n"],
      ["no-explicit-any-return", "export function load(): any {\n  return 1;\n}\n"],
      ["empty-catch", "export function save(): void {\n  try {\n    load();\n  } catch {}\n}\ndeclare function load(): void;\n"],
      ["catch-without-narrowing", "export function save(): void {\n  try {\n    load();\n  } catch (error) {\n    console.log(error);\n  }\n}\ndeclare function load(): void;\n"],
    ];

    test("a clean file passes with exit 0, using the caller's typescript", () => {
      const result = check("clean.ts", "export const answer: number = 42;\n");
      expect(result.stdout).toContain("No violations in 1 file(s).");
      expect(result.status).toBe(0);
    });

    test.each(bad)("the %s rule fires on a minimal bad file", (rule, source) => {
      const result = check("bad.ts", source);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(new RegExp(`bad\\.ts:\\d+:\\d+: \\[${rule}\\] `));
      expect(result.stderr).toContain("violation(s) in 1 file(s).");
    });

    const waived: Array<[string, string]> = [
      ["no-any-annotation", "export function pay(amount: any): void { // no-excuse-ok: any\n  void amount;\n}\n"],
      ["no-explicit-any-return", "export function load(): any { // no-excuse-ok: any\n  return 1;\n}\n"],
      ["empty-catch", "export function save(): void {\n  try {\n    load();\n  } catch {} // no-excuse-ok: catch\n}\ndeclare function load(): void;\n"],
      ["catch-without-narrowing", "export function save(): void {\n  try {\n    load();\n  } catch (error) { // no-excuse-ok: catch\n    console.log(error);\n  }\n}\ndeclare function load(): void;\n"],
    ];

    test.each(waived)("the waiver of %s suppresses it", (_rule, source) => {
      const result = check("waived.ts", source);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    test("a catch that narrows with instanceof or re-throws passes", () => {
      const source = "export function save(): void {\n  try {\n    load();\n  } catch (error) {\n    if (error instanceof RangeError) return;\n    throw error;\n  }\n}\ndeclare function load(): void;\n";
      expect(check("narrow.ts", source).status).toBe(0);
    });

    test("the entry point the README shows as good passes the checker", () => {
      const readme = readFileSync(join(references, "typescript", "README.md"), "utf8");
      const example = /\/\/ GOOD: the process entry point[^]*?(?=```)/.exec(readme)![0];
      const result = check("entry.ts", `declare function serve(): Promise<void>;\n${example}`);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    test("the size rule: 250 lines of code pass, 251 do not, a marker with a reason waives it", () => {
      const source = (count: number, head = "") => `${head}${Array.from({ length: count }, (_, index) => `export const v${index} = ${index};\n`).join("")}// a comment\n`;
      expect(check("big.ts", source(250)).status).toBe(0);
      const over = check("big.ts", source(251));
      expect(over.status).toBe(1);
      expect(over.stderr).toContain("big.ts:1:1: [oversized-file] 251 lines of code");
      expect(check("big.ts", source(251, "// allow: SIZE_OK — one table\n")).status).toBe(0);
    });

    test("folders are walked without node_modules, dist or declaration files", () => {
      put("caller/src/ok.ts", "export const ok = 1;\n");
      put("caller/src/types.d.ts", "export declare let loose: any;\n");
      put("caller/src/view.tsx", "export const view = <div>{1}</div>;\n");
      put("caller/dist/out.ts", "export let leaked = 1;\n");
      const result = node("check-typescript.mjs", [caller], { cwd: caller });
      expect(result.stdout).toContain("No violations in 2 file(s).");
      expect(result.status).toBe(0);
    });

    test("a caller project without typescript fails with exit 2 naming the package and the folder", () => {
      const bare = join(dir, "bare");
      mkdirSync(bare);
      const file = put("bare/clean.ts", "export const answer = 42;\n");
      const result = node("check-typescript.mjs", [file], { cwd: bare });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('"typescript"');
      expect(result.stderr).toContain(bare);
    });

    test("no arguments, a missing path and no TypeScript files exit 2", () => {
      expect(node("check-typescript.mjs", [], { cwd: caller }).status).toBe(2);
      expect(node("check-typescript.mjs", [join(caller, "absent.ts")], { cwd: caller }).status).toBe(2);
      mkdirSync(join(caller, "empty"));
      expect(node("check-typescript.mjs", [join(caller, "empty")], { cwd: caller }).status).toBe(2);
    });
  });

  describe("new-project.mjs", () => {
    let bin = "";
    let log = "";
    const fakes: Record<string, string> = {
      uv: [
        'if [ "$1" = init ]; then',
        '  target="$3"; name=$(basename "$target"); mkdir -p "$target"',
        '  printf \'[project]\\nname = "%s"\\nversion = "0.1.0"\\n\\n[dependency-groups]\\ndev = [\\n    "stale>=1",\\n]\\n\\n[build-system]\\nrequires = ["hatchling"]\\n\' "$name" > "$target/pyproject.toml"',
        '  if [ "$2" = --lib ]; then mkdir -p "$target/src/$(echo "$name" | tr - _)"; fi',
        "fi",
      ].join("\n"),
      cargo: [
        'target="$2"; name="$4"; mkdir -p "$target/src"',
        'printf \'[package]\\nname = "%s"\\nversion = "0.1.0"\\nedition = "%s"\\n\\n[dependencies]\\n\' "$name" "${FAKE_EDITION:-2024}" > "$target/Cargo.toml"',
        "printf 'fn main() {}\\n' > \"$target/src/main.rs\"",
      ].join("\n"),
      go: ['if [ -n "$FAKE_GO_FAIL" ]; then echo "go: broken" >&2; exit 1; fi', 'printf \'module %s\\n\\ngo 1.25\\n\' "$3" > go.mod'].join("\n"),
    };
    beforeEach(() => {
      bin = join(dir, "bin");
      log = join(dir, "calls.log");
      mkdirSync(bin);
      for (const [name, body] of Object.entries(fakes)) {
        writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $* @ $PWD" >> "$FAKE_LOG"\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
      }
    });
    const scaffold = (args: string[], extra: Record<string, string> = {}) =>
      node("new-project.mjs", args, { cwd: dir, env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, FAKE_LOG: log, ...extra } });
    const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

    test("python: uv init, the strict pyproject tables, dev tools, tests and .gitignore", () => {
      const result = scaffold(["python", "ledger", "--path", "work"]);
      expect(result.status).toBe(0);
      const project = join(dir, "work", "ledger");
      expect(calls()).toEqual([`uv init --app work/ledger @ ${dir}`, `uv add --dev basedpyright ruff pytest pytest-cov @ ${project}`]);
      const pyproject = parseToml(join(project, "pyproject.toml"));
      expect(at(pyproject, "project", "name")).toBe("ledger");
      expect(at(pyproject, "build-system", "requires")).toEqual(["hatchling"]);
      expect([...(at(pyproject, "dependency-groups", "dev") as string[])].sort()).toEqual(["basedpyright>=1.21", "pytest-cov>=5", "pytest>=8", "ruff>=0.8"]);
      expect(at(pyproject, "tool", "basedpyright")).toEqual({
        typeCheckingMode: "all",
        pythonVersion: "3.13",
        reportMissingTypeStubs: false,
        reportUnknownMemberType: false,
        reportUnknownArgumentType: false,
        reportUnknownVariableType: false,
        reportUnknownLambdaType: false,
        reportUnknownParameterType: false,
        reportUnnecessaryIsInstance: false,
        reportUnusedCallResult: false,
        reportImplicitOverride: false,
      });
      expect(at(pyproject, "tool", "ruff", "target-version")).toBe("py313");
      expect(at(pyproject, "tool", "ruff", "line-length")).toBe(120);
      expect(at(pyproject, "tool", "ruff", "lint", "select")).toEqual(["ALL"]);
      expect([...(at(pyproject, "tool", "ruff", "lint", "ignore") as string[])].sort()).toEqual(["COM812", "CPY001", "D1", "FBT", "FIX", "ISC001", "PLR2004", "S101", "TD"]);
      expect(at(pyproject, "tool", "ruff", "lint", "per-file-ignores")).toEqual({ "tests/**/*.py": ["S101", "PLR2004", "SLF001", "D", "ARG", "ANN"] });
      expect(at(pyproject, "tool", "ruff", "lint", "pydocstyle", "convention")).toBe("google");
      expect(at(pyproject, "tool", "pytest", "ini_options")).toEqual({ testpaths: ["tests"], addopts: "-ra --strict-markers --strict-config" });
      expect(existsSync(join(project, "tests", "__init__.py"))).toBe(true);
      expect(readFileSync(join(project, ".gitignore"), "utf8").trim().split("\n").sort()).toEqual(["*.egg-info/", "*.py[cod]", "*.so", ".basedpyright/", ".coverage", ".ruff_cache/", ".venv/", "__pycache__/", "dist/", "htmlcov/"]);
      expect(existsSync(join(project, "src", "ledger", "py.typed"))).toBe(false);
      expect(result.stdout).toContain("cd ledger && uv sync && uv run basedpyright . && uv run ruff check .");
    });

    test("python: the greeting of uv is replaced by one that passes the rules, other entry points are left alone", () => {
      const greets = (text: string) => ({ ...process.env, PATH: `${bin}:/usr/bin:/bin`, FAKE_LOG: log, FAKE_MAIN: text });
      writeFileSync(join(bin, "uv"), `#!/bin/sh\n${fakes.uv}\nif [ "$1" = init ]; then mkdir -p "$target/src/$name"; printf '%s\\n' "$FAKE_MAIN" > "$target/src/$name/__init__.py"; fi\n`);
      expect(node("new-project.mjs", ["python", "ledger"], { cwd: dir, env: greets('def main() -> None:\n    print("Hello from ledger!")') }).status).toBe(0);
      const entry = readFileSync(join(dir, "ledger", "src", "ledger", "__init__.py"), "utf8");
      expect(entry).toContain('sys.stdout.write("Hello from ledger!\\n")');
      expect(entry).not.toContain("print(");
      expect(node("new-project.mjs", ["python", "shop"], { cwd: dir, env: greets("VALUE = 1") }).status).toBe(0);
      expect(readFileSync(join(dir, "shop", "src", "shop", "__init__.py"), "utf8")).toBe("VALUE = 1\n");
    });

    test("python: without uv it says how to install it, and a failed uv add is told but ends well", () => {
      mkdirSync(join(dir, "nothing"));
      const none = node("new-project.mjs", ["python", "ledger"], { cwd: dir, env: { ...process.env, PATH: join(dir, "nothing") } });
      expect([none.status, none.stdout, none.stderr.includes("https://astral.sh/uv/install.sh")]).toEqual([1, "", true]);
      writeFileSync(join(bin, "uv"), `#!/bin/sh\nif [ "$1" = add ]; then echo "no network" >&2; exit 2; fi\n${fakes.uv}\n`);
      const offline = scaffold(["python", "ledger"]);
      expect([offline.status, offline.stderr.includes("no network")]).toEqual([0, true]);
    });

    test("python --lib: uv init --lib and a py.typed marker in the package", () => {
      expect(scaffold(["python", "tax-tools", "--lib"]).status).toBe(0);
      expect(calls()[0]).toBe(`uv init --lib tax-tools @ ${dir}`);
      expect(existsSync(join(dir, "tax-tools", "src", "tax_tools", "py.typed"))).toBe(true);
    });

    test("rust: cargo init, MSRV and publish flags, every lint, deny.toml, rustfmt.toml, toolchain", () => {
      const result = scaffold(["rust", "billing"]);
      expect(result.status).toBe(0);
      const project = join(dir, "billing");
      expect(calls()).toEqual([`cargo init ${project} --name billing @ ${dir}`]);
      const manifest = parseToml(join(project, "Cargo.toml"));
      expect(at(manifest, "package")).toEqual({ name: "billing", version: "0.1.0", edition: "2024", "rust-version": "1.85", publish: false });
      expect(at(manifest, "lints", "rust")).toEqual({
        unsafe_op_in_unsafe_fn: "deny",
        missing_docs: "warn",
        missing_debug_implementations: "warn",
        unreachable_pub: "warn",
        unused_must_use: "deny",
        elided_lifetimes_in_paths: "warn",
        non_ascii_idents: "deny",
        trivial_numeric_casts: "warn",
        unused_lifetimes: "warn",
        single_use_lifetimes: "warn",
        unexpected_cfgs: { level: "deny", "check-cfg": ["cfg(loom)"] },
      });
      const group = (level: string) => ({ level, priority: -1 });
      expect(at(manifest, "lints", "clippy")).toEqual({
        all: group("deny"),
        pedantic: group("warn"),
        nursery: group("warn"),
        cargo: group("warn"),
        undocumented_unsafe_blocks: "deny",
        multiple_unsafe_ops_per_block: "deny",
        unwrap_used: "deny",
        expect_used: "deny",
        panic: "deny",
        todo: "deny",
        unimplemented: "deny",
        dbg_macro: "deny",
        print_stdout: "warn",
        print_stderr: "warn",
        allow_attributes: "deny",
        allow_attributes_without_reason: "deny",
        let_underscore_must_use: "deny",
        indexing_slicing: "deny",
        mem_forget: "deny",
        clone_on_ref_ptr: "warn",
        module_name_repetitions: { level: "allow" },
        must_use_candidate: { level: "allow" },
      });
      expect(parseToml(join(project, "deny.toml"))).toEqual({
        advisories: { yanked: "deny" },
        licenses: { private: { ignore: true }, allow: ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Unicode-3.0", "Zlib"] },
        bans: { "multiple-versions": "warn", wildcards: "deny" },
        sources: { "unknown-registry": "deny", "unknown-git": "deny" },
      });
      expect(parseToml(join(project, "rustfmt.toml"))).toEqual({ edition: "2024", max_width: 100, use_field_init_shorthand: true, use_try_shorthand: true });
      expect(parseToml(join(project, "rust-toolchain.toml"))).toEqual({ toolchain: { channel: "stable", components: ["rustfmt", "clippy", "rust-src"], profile: "default" } });
      const main = readFileSync(join(project, "src", "main.rs"), "utf8");
      expect(main).toContain("fn main() -> std::io::Result<()>");
      expect(main).toContain('"Hello, world!"');
      expect(result.stderr).toContain(`cd ${project} && cargo check`);
    });

    test("rust: a cargo that makes an older edition, or no cargo at all, exits 1", () => {
      const old = scaffold(["rust", "legacy"], { FAKE_EDITION: "2021" });
      expect(old.status).toBe(1);
      expect(old.stderr).toContain("1.85");
      mkdirSync(join(dir, "nothing"));
      const none = node("new-project.mjs", ["rust", "orphan"], { cwd: dir, env: { ...process.env, PATH: join(dir, "nothing") } });
      expect(none.status).toBe(1);
      expect(none.stderr).toContain("cargo not found");
    });

    test("go: the layout, go mod init with the module, and every template rendered", () => {
      const result = scaffold(["go", "payments", "--module", "example.com/acme/payments", "--purpose", "gRPC"]);
      expect(result.status).toBe(0);
      const project = join(dir, "payments");
      expect(calls()).toEqual([`go mod init example.com/acme/payments @ ${project}`]);
      expect(readFileSync(join(project, "go.mod"), "utf8")).toContain("go 1.25");
      for (const folder of ["cmd/server", "internal/cmd", "internal/config", "internal/api", "internal/domain", "internal/obs", ".github/workflows"]) {
        expect(statSync(join(project, folder)).isDirectory()).toBe(true);
      }
      const files = [".golangci.yml", "Taskfile.yml", ".editorconfig", ".gitignore", ".github/workflows/ci.yml", "internal/cmd/run.go", "internal/config/config.go", "cmd/server/main.go", "AGENTS.md", "README.md"];
      for (const file of files) expect(readFileSync(join(project, file), "utf8")).not.toContain("@@");
      expect(readFileSync(join(project, "cmd/server/main.go"), "utf8")).toContain('"example.com/acme/payments/internal/cmd"');
      expect(readFileSync(join(project, "AGENTS.md"), "utf8")).toContain("gRPC service");
      expect(readFileSync(join(project, "README.md"), "utf8").split("\n")[0]).toBe("# payments");
      const lint = Bun.YAML.parse(readFileSync(join(project, ".golangci.yml"), "utf8"));
      expect(at(lint, "version")).toBe("2");
      expect(at(lint, "run")).toEqual({ timeout: "5m", tests: true, "modules-download-mode": "readonly" });
      const linters = "bodyclose contextcheck copyloopvar dupl dupword errcheck errorlint exhaustive fatcontext funlen gocognit gocyclo gosec govet ineffassign intrange lll makezero misspell nestif nilerr nilnil perfsprint prealloc recvcheck revive rowserrcheck sloglint sqlclosecheck staticcheck testifylint unconvert unparam unused usetesting whitespace";
      expect([...(at(lint, "linters", "enable") as string[])].sort()).toEqual(linters.split(" "));
      expect([...(at(lint, "formatters", "enable") as string[])].sort()).toEqual(["gofumpt", "goimports"]);
      expect(at(lint, "formatters", "settings", "goimports", "local-prefixes")).toEqual(["example.com/acme/payments"]);
      expect(at(lint, "linters", "settings", "funlen")).toEqual({ lines: 90, statements: 60 });
      expect(at(lint, "linters", "settings", "gocognit", "min-complexity")).toBe(25);
      expect(at(lint, "linters", "settings", "gocyclo", "min-complexity")).toBe(15);
      expect(at(lint, "linters", "settings", "lll")).toEqual({ "line-length": 120, "tab-width": 4 });
      expect(at(lint, "linters", "settings", "exhaustive", "check")).toEqual(["switch", "mapliteral", "typeswitch"]);
      const [relaxed] = at(lint, "linters", "exclusions", "rules") as { path: string; linters: string[] }[];
      expect(relaxed!.linters).toEqual(["funlen", "lll", "dupl", "gosec"]);
      expect(["store_test.go", "store.go"].map((name) => new RegExp(relaxed!.path).test(name))).toEqual([true, false]);
      expect(Object.keys(lint as object).sort()).toEqual(["formatters", "issues", "linters", "run", "version"]);
      expect(Object.keys(at(lint, "issues") as object).sort()).toEqual(["max-issues-per-linter", "max-same-issues"]);
      const tasks = Bun.YAML.parse(readFileSync(join(project, "Taskfile.yml"), "utf8"));
      expect(at(tasks, "tasks", "default", "deps")).toEqual(["fmt", "lint", "test"]);
      expect(at(tasks, "tasks", "ci", "deps")).toEqual(["fmt", "lint", "test", "build"]);
      const ci = Bun.YAML.parse(readFileSync(join(project, ".github/workflows/ci.yml"), "utf8"));
      expect(at(ci, "jobs", "ci", "steps")).toContainEqual({ uses: "actions/setup-go@v7", with: { "go-version-file": "go.mod", cache: true } });
      expect(at(ci, "jobs", "ci", "steps")).toContainEqual({ name: "Lint", uses: "golangci/golangci-lint-action@v10.0.0", with: { version: "v2.16" } });
      expect(readFileSync(join(references, "go", "bootstrap.md"), "utf8")).toContain(readFileSync(join(project, ".github/workflows/ci.yml"), "utf8").replace(/^#.*\n/, ""));
      expect(result.stderr).toContain("go get github.com/caarlos0/env/v11");
    });

    test("go: when go mod init fails a go.mod for go 1.26 is written, and the module defaults to the name", () => {
      const result = scaffold(["go", "ledger"], { FAKE_GO_FAIL: "1" });
      expect(result.status).toBe(0);
      expect(readFileSync(join(dir, "ledger", "go.mod"), "utf8")).toBe("module ledger\n\ngo 1.26\n");
      expect(readFileSync(join(dir, "ledger", "AGENTS.md"), "utf8")).toContain("HTTP service");
    });

    test("typescript: package.json, the strict tsconfig, oxlint and oxfmt with the local plugin, the entry and .gitignore", () => {
      const result = scaffold(["typescript", "storefront"]);
      expect(result.status).toBe(0);
      const project = join(dir, "storefront");
      expect(calls()).toEqual([]);
      const manifest = parseJson(join(project, "package.json"));
      expect(at(manifest, "name")).toBe("storefront");
      expect(at(manifest, "type")).toBe("module");
      expect(at(manifest, "dependencies")).toEqual({ hono: "^5.0.3", zod: "^4.0.0" });
      expect(at(manifest, "devDependencies")).toEqual({ "@types/bun": "latest", oxfmt: "0.83.0", oxlint: "1.98.0", "oxlint-tsgolint": "7.1.2000", typescript: "^7.1.2" });
      // oxfmt keeps a manifest in this order; the check of a fresh project fails otherwise.
      expect(Object.keys(manifest as object)).toEqual(["name", "version", "private", "type", "scripts", "dependencies", "devDependencies"]);
      expect(Object.keys(at(manifest, "devDependencies") as object)).toEqual(["@types/bun", "oxfmt", "oxlint", "oxlint-tsgolint", "typescript"]);
      expect(at(manifest, "scripts", "check")).toBe("oxlint --type-aware --deny-warnings && oxfmt --check && tsc --noEmit && bun test");
      const options = at(parseJson(join(project, "tsconfig.json")), "compilerOptions");
      for (const flag of ["strict", "noUncheckedIndexedAccess", "exactOptionalPropertyTypes", "noFallthroughCasesInSwitch", "noPropertyAccessFromIndexSignature", "verbatimModuleSyntax", "isolatedModules", "noEmit", "skipLibCheck"]) {
        expect([flag, at(options, flag)]).toEqual([flag, true]);
      }
      expect(at(options, "moduleResolution")).toBe("bundler");
      expect(at(options, "types")).toEqual(["bun-types"]);
      const templates = join(scripts, "templates", "ts");
      expect(readFileSync(join(project, ".oxlintrc.json"), "utf8")).toBe(readFileSync(join(templates, "oxlintrc.json"), "utf8"));
      const lint = parseJson(join(project, ".oxlintrc.json"));
      for (const rule of ["typescript/no-explicit-any", "typescript/no-floating-promises", "typescript/switch-exhaustiveness-check", "import/no-default-export", "programming/require-suppression-reason"]) expect([rule, at(lint, "rules", rule)]).toEqual([rule, "error"]);
      expect(at(lint, "jsPlugins")).toEqual([{ name: "programming", specifier: "./lint/oxlint-plugin/index.js" }]);
      expect(at(parseJson(join(project, ".oxfmtrc.json")), "printWidth")).toBe(100);
      for (const file of ["index.js", "em-dash.js", "suppression.js", "LICENSE"]) expect([file, existsSync(join(project, "lint", "oxlint-plugin", file))]).toEqual([file, true]);
      expect(readFileSync(join(project, "lint", "oxlint-plugin", "LICENSE"), "utf8")).toContain("T3 Tools Inc.");
      expect(existsSync(join(project, "biome.json"))).toBe(false);
      expect(readFileSync(join(project, "src", "index.ts"), "utf8")).toContain("new Hono()");
      // Without a test file `bun test`, and with it the check of a fresh project, fails.
      expect(readFileSync(join(project, "src", "index.test.ts"), "utf8")).toContain('import { app } from "./index";');
      expect(readFileSync(join(project, "tsconfig.json"), "utf8")).toContain('"include": ["src/**/*.ts"],');
      expect(readFileSync(join(project, ".gitignore"), "utf8").split("\n")).toContain("node_modules/");
      expect(result.stdout).toContain("lint: oxlint (type-aware with oxlint-tsgolint) and oxfmt");
      expect(result.stdout).toContain("cd storefront && bun install && bun run check");
    });

    test("typescript: a folder that already uses Biome gets a Biome project, and --lint decides by hand", () => {
      mkdirSync(join(dir, "monorepo", "apps"), { recursive: true });
      writeFileSync(join(dir, "monorepo", "biome.jsonc"), "{}\n");
      const kept = scaffold(["typescript", "shop", "--path", "monorepo/apps"]);
      expect(kept.status).toBe(0);
      const project = join(dir, "monorepo", "apps", "shop");
      expect(kept.stdout).toContain(`lint: Biome, as the workspace already uses it (${join(dir, "monorepo", "biome.jsonc")})`);
      expect(at(parseJson(join(project, "package.json")), "devDependencies")).toEqual({ "@types/bun": "latest", "@biomejs/biome": "^2.6.0", typescript: "^7.1.2" });
      expect(at(parseJson(join(project, "package.json")), "scripts", "check")).toBe("biome check . && tsc --noEmit && bun test");
      const biome = parseJson(join(project, "biome.json"));
      expect(at(biome, "linter", "rules", "suspicious")).toEqual({ noExplicitAny: "error" });
      expect(at(biome, "linter", "rules", "style", "noNonNullAssertion")).toBe("error");
      expect(at(biome, "formatter", "lineWidth")).toBe(100);
      expect(existsSync(join(project, ".oxlintrc.json"))).toBe(false);
      expect(scaffold(["typescript", "fresh", "--path", "monorepo/apps", "--lint", "oxc"]).status).toBe(0);
      expect(existsSync(join(dir, "monorepo", "apps", "fresh", ".oxlintrc.json"))).toBe(true);
      expect(scaffold(["typescript", "plain", "--lint", "biome"]).stdout).toContain("lint: Biome\n");
      expect(scaffold(["typescript", "odd", "--lint", "eslint"]).status).toBe(2);
      expect(scaffold(["go", "odd", "--lint", "oxc"]).status).toBe(2);
    });

    test.each(["python", "rust", "go", "typescript"])("%s refuses an existing target folder with exit 1 and runs no tool", (language) => {
      mkdirSync(join(dir, "taken"));
      const result = scaffold([language, "taken"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("already exists");
      expect(calls()).toEqual([]);
    });

    test("bad usage exits 2", () => {
      expect(scaffold([]).status).toBe(2);
      expect(scaffold(["cobol", "x"]).status).toBe(2);
      expect(scaffold(["rust", "x", "--lib"]).status).toBe(2);
    });
  });

  describe("new-script.mjs", () => {
    test("writes a PEP 723 script with the listed deps and makes it executable", () => {
      const target = join(dir, "out", "fetch.py");
      const result = node("new-script.mjs", ["fetch", "-o", target, "--deps", "httpx2[http2]", "-d", "polars", "--py", "3.12"]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`uv run ${target}`);
      const text = readFileSync(target, "utf8");
      const lines = text.split("\n");
      expect(lines[0]).toBe("#!/usr/bin/env -S uv run --script");
      const block = lines.slice(lines.indexOf("# /// script") + 1, lines.indexOf("# ///"));
      expect(block).toEqual(['# requires-python = ">=3.12"', "# dependencies = [", '#     "httpx2[http2]",', '#     "polars",', "# ]"]);
      expect(text).toContain("from __future__ import annotations");
      expect(text).toContain('if __name__ == "__main__":');
      if (process.platform !== "win32") expect(statSync(target).mode & 0o111).toBe(0o111);
      const checked = run(python(), [join(scripts, "check-python.py"), target]);
      expect(checked.stderr).toBe("");
      expect(checked.status).toBe(0);
    });

    test("defaults to <tmpdir>/uv-scripts/<name>.py, Python 3.13 and an empty deps list", () => {
      const result = node("new-script.mjs", ["report.py"], { env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir } });
      expect(result.status).toBe(0);
      const text = readFileSync(join(dir, "uv-scripts", "report.py"), "utf8");
      expect(text).toContain('# requires-python = ">=3.13"');
      expect(text).not.toMatch(/^# {5}"/m);
    });

    test("no name exits 2", () => {
      expect(node("new-script.mjs", []).status).toBe(2);
    });
  });
});

describe("references", () => {
  const listFiles = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? listFiles(join(folder, entry.name)).map((name) => `${entry.name}/${name}`) : [entry.name]));
  const referenceFiles = listFiles(references).map((name) => `references/${name}`);
  const texts = new Map<string, string>([["SKILL.md", readFileSync(join(skill, "SKILL.md"), "utf8")], ...referenceFiles.map((name) => [name, readFileSync(join(skill, name), "utf8")] as const)]);
  const languages = ["python", "rust", "rust-ub", "typescript", "go"];

  /** Paths a text points at: `references/x/y.md`, and in SKILL.md the bare names listed after a language folder. */
  function pointers(name: string, text: string): string[] {
    const found = [...text.matchAll(/`(references\/[\w/-]+\.md)`/g)].map((match) => match[1]!);
    if (name === "SKILL.md")
      for (const line of text.split("\n")) {
        const folder = /^\*\*\w+\*\* \(`(references\/[\w-]+\/)`/.exec(line)?.[1];
        if (folder === undefined) continue;
        for (const [, file] of line.matchAll(/`([\w-]+\.md)`/g)) found.push(`${folder}${file}`);
      }
    return found;
  }

  test("every reference a text points at is there", () => {
    for (const [name, text] of texts) for (const path of pointers(name, text)) expect([name, path, existsSync(join(skill, path))]).toEqual([name, path, true]);
  });

  test("every reference can be reached from SKILL.md", () => {
    const reached = new Set<string>(["SKILL.md"]);
    const queue = ["SKILL.md"];
    while (queue.length > 0) {
      const name = queue.shift()!;
      for (const path of pointers(name, texts.get(name) ?? ""))
        if (!reached.has(path)) {
          reached.add(path);
          queue.push(path);
        }
    }
    expect(referenceFiles.filter((name) => !reached.has(name))).toEqual([]);
  });

  test("each language README names every file of its folder", () => {
    for (const language of languages) {
      const readme = texts.get(`references/${language}/README.md`) ?? "";
      const siblings = referenceFiles.filter((name) => name.startsWith(`references/${language}/`) && !name.endsWith("/README.md"));
      expect(siblings.length).toBeGreaterThan(0);
      for (const sibling of siblings) expect([language, sibling, readme.includes(sibling.split("/").at(-1)!)]).toEqual([language, sibling, true]);
    }
  });

  test("every script a text names exists in the skill", () => {
    for (const [name, text] of texts)
      for (const [, script] of text.matchAll(/scripts\/((?:check|new|mutation)-[\w-]+\.(?:mjs|py))/g)) expect([name, script, existsSync(join(scripts, script!))]).toEqual([name, script, true]);
  });

  test("the description routes all four languages", () => {
    const description = /^description: "(.*)"$/m.exec(texts.get("SKILL.md") ?? "")?.[1] ?? "";
    for (const extension of [".py", ".rs", ".ts", ".go"]) expect(description).toContain(extension);
  });
});
