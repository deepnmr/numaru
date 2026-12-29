import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { advice, comments, isMemo, newComments, wanted } from "../../src/edits/comments.ts";
import { findComments, syntaxOf } from "../../src/edits/scan.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

const found = (path: string, source: string) => findComments(source, syntaxOf(path)!).map(({ line, text }) => `${line} ${text}`);

test.each<[string, string, string[]]>([
  ["a.ts", 'const a = "// no"; // yes\nconst b = `/* no */ ${f("//no") /* in */} // no`;\n/* two\nlines */', ["1 // yes", "2 /* in */", "3 /* two\nlines */"]],
  ["a.ts", "const r = /[/*]\\/\\/x/; // yes\nconst d = a / b; // half\nfetch('https://host/a');", ["1 // yes", "2 // half"]],
  ["a.tsx", "<p>don't stop https://host/x</p>\n{/* note */}", ["2 /* note */"]],
  ["a.ts", "const s = `a${{ b: `${c}` }.b}`; // end", ["1 // end"]],
  ["a.py", 'def f():\n    """Say hello."""\n    x = "# no"  # yes\n    return """\n# no\n"""', ["2 \"\"\"Say hello.\"\"\"", "3 # yes"]],
  ["a.rs", "fn f<'a>(x: &'a str) {} // one\nlet q = '\"'; /* a /* b */ c */ let s = r#\"// no\"#;", ["1 // one", "2 /* a /* b */ c */"]],
  ["a.go", "x := `// no\n// no`\n// yes", ["3 // yes"]],
  ["a.sh", "#!/bin/bash\necho $# ${#a} \"# no\" # yes\ncat <<'EOF'\n# no\nEOF\n# last", ["1 #!/bin/bash", "2 # yes", "6 # last"]],
  ["a.yml", "run: |\n  # no\n  make\nurl: a#b # yes\nit: don't # also", ["4 # yes", "5 # also"]],
  ["a.rb", "=begin\ntext\n=end\nx = \"#{y}\" # yes", ["1 =begin\ntext\n=end", "4 # yes"]],
  ["a.lua", "--[[ long ]] x = [[ -- no ]] -- yes", ["1 --[[ long ]]", "1 -- yes"]],
  ["a.sql", "select '-- no' -- yes", ["1 -- yes"]],
  ["a.ml", "let a = (* one (* two *) *) 1", ["1 (* one (* two *) *)"]],
  ["a.html", "<a href='//x'>// no</a><!-- yes -->", ["1 <!-- yes -->"]],
  ["a.css", "a { background: url(//x) } /* yes */", ["1 /* yes */"]],
  ["Dockerfile", "RUN echo # no\n# yes", ["2 # yes"]],
  ["a.php", "#[Attr]\n$a = '// no'; # yes", ["2 # yes"]],
])("finds the comments of %s", (path, source, expected) => {
  expect(found(path, source)).toEqual(expected);
});

test("text and data files are not code", () => {
  for (const path of ["a.md", "a.json", "README", "a.constructor"]) expect(syntaxOf(path)).toBeUndefined();
});

test("comments that programs read and steps of a test are left alone", () => {
  const free = ["#!/bin/sh", "# noqa: E501", "// @ts-ignore", "// eslint-disable-next-line", "/* eslint-disable */", "/** @type {string} */", "//go:build linux", "// given", "# When & Then", "// @allow", "// -----", "# type: ignore", "/// <reference path=\"x\" />", "// #region a"];
  for (const text of free) expect([text, wanted({ text, line: 1 })]).toEqual([text, false]);
  for (const text of ["// given a user", "// Count the rows", "# 합계를 구한다", "/** Adds. */"]) expect([text, wanted({ text, line: 1 })]).toEqual([text, true]);
});

test("notes about the change are told apart", () => {
  for (const text of ["// Changed from a to b", "# Added retry", "/* Refactored */", "// NOTE: slow", "// this fixes the bug", "// foo -> bar"]) expect([text, isMemo({ text, line: 1 })]).toEqual([text, true]);
  for (const text of ["// Address of the host", "// The added weight", "// Moves are rare"]) expect([text, isMemo({ text, line: 1 })]).toEqual([text, false]);
  expect(advice("a.ts", [{ text: "// Added retry", line: 3 }], true)).toContain("- line 3: [about the change] // Added retry");
});

test("an edit is judged by what it adds", () => {
  const pieces = [{ before: "// Old one\nx", after: "// old one\ny // new one" }];
  expect(newComments("a.ts", pieces).map(({ text }) => text)).toEqual(["// new one"]);
});

test("the result of an edit carries the advice, once per file and turn", async () => {
  fake = createFake(comments);
  mkdirSync(join(fake.home, "src"));
  writeFileSync(join(fake.home, "src", "a.ts"), "x");
  writeFileSync(join(fake.home, "b.md"), "x");
  const fire = (toolName: string, input: unknown, isError = false) =>
    fake!.fire("tool_result", { toolName, toolCallId: "1", input, content: [{ type: "text", text: "ok" }], isError });
  const edit = { path: "src/a.ts", edits: [{ oldText: "a", newText: "b // Count" }] };
  const [first] = await fire("edit", edit);
  expect(first?.content?.[0]?.text).toBe("ok");
  expect(first?.content?.[1]?.text).toContain("src/a.ts has new comments");
  expect(first?.content?.[1]?.text).toContain("- // Count");
  expect(await fire("edit", edit)).toEqual([undefined]);
  await fake.fire("turn_start", {});
  expect((await fire("edit", edit))[0]?.content).toHaveLength(2);
  await fake.fire("turn_start", {});
  expect(await fire("edit", edit, true)).toEqual([undefined]);
  expect(await fire("bash", { command: "x" })).toEqual([undefined]);
  expect(await fire("write", { path: "b.md", content: "# Title" })).toEqual([undefined]);
  expect(await fire("write", { path: "src/a.ts", content: "const a = 1;" })).toEqual([undefined]);
  fake.setSettings("comments", { prompt: "Found:\n{{comments}}" });
  expect((await fire("write", { path: "src/a.ts", content: "\n// $& Sum" }))[0]?.content?.[1]?.text).toBe("Found:\n- line 2: // $& Sum");
});

test("a whole written file is judged with every comment in it, as the original checker does: old ones are told as case 1", async () => {
  fake = createFake(comments);
  const old = "// this old comment was already in the file\nconst a = 1;\n";
  writeFileSync(join(fake.home, "a.ts"), old);
  writeFileSync(join(fake.home, "a.py"), "x");
  const fire = (toolName: string, input: unknown) => fake!.fire("tool_result", { toolName, toolCallId: "1", input, content: [{ type: "text", text: "ok" }], isError: false });
  const [written] = await fire("write", { path: "a.ts", content: old });
  expect(written?.content?.[1]?.text).toContain("- line 1: // this old comment was already in the file");
  expect(written?.content?.[1]?.text).toContain("1. It was there before this change: leave it.");
  await fake.fire("turn_start", {});
  expect(await fire("edit", { path: "a.ts", edits: [{ oldText: old, newText: old.replace("1", "2") }] })).toEqual([undefined]);
  expect(await fire("write", { path: "a.ts", content: "const a = 1;\n" })).toEqual([undefined]);
  const [python] = await fire("write", { path: "a.py", content: 'def f():\n    """Old docstring."""\n    # given\n    return 1  # noqa: E501\n' });
  expect(python?.content?.[1]?.text).toEndWith('- line 2: """Old docstring."""');
});
