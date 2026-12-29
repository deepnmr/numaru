// The two rules of the programming skill's oxlint plugin, run with a stand-in for the context oxlint gives a rule.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const plugin = fileURLToPath(new URL("../../skills/programming/scripts/templates/ts/plugin/", import.meta.url));
const { default: rules } = await import(join(plugin, "index.js"));

type Comment = { value: string; loc: { start: { line: number; column: number }; end: { line: number; column: number } } };
/** The line comments of a source as oxlint lists them, and its disable directives with what follows "--". */
function context(source: string) {
  const lines = source.split("\n");
  const comments: Comment[] = lines.flatMap((line, index) => {
    const column = line.indexOf("//");
    return column < 0 ? [] : [{ value: line.slice(column + 2), loc: { start: { line: index + 1, column }, end: { line: index + 1, column: line.length } } }];
  });
  const directives = comments.flatMap((comment) => {
    const [head = "", ...why] = comment.value.split(" -- ");
    const found = /^\s*(?:oxlint|eslint)-(disable|enable)/.exec(head);
    return found ? [{ type: found[1], node: comment, justification: why.join(" -- ") }] : [];
  });
  const reported: number[] = [];
  return {
    reported,
    sourceCode: { lines, getAllComments: () => comments, getDisableDirectives: () => ({ directives }) },
    report: ({ loc, node }: { loc?: Comment["loc"]; node?: { line: number } }) => reported.push(loc?.start.line ?? node?.line ?? 0),
  };
}

test("an em dash in product copy is found in strings, template parts and JSX text, also escaped, never in a pattern", () => {
  const found = context("");
  const visit = rules.rules["no-em-dash-copy"].create(found);
  visit.Literal({ value: "Saved \u2014 done", line: 1 });
  visit.Literal({ value: /\u2014/, line: 2 });
  visit.Literal({ value: 3, line: 3 });
  visit.TemplateElement({ value: { cooked: "a\u2014b" }, line: 4 });
  visit.JSXText({ value: "Read \u2014 then go", line: 5 });
  visit.Literal({ value: "Saved, done", line: 6 });
  expect(found.reported).toEqual([1, 4, 5]);
});

test("a suppression says why after -- or in a comment above it; enabling again needs no reason", () => {
  const source = [
    "// oxlint-disable-next-line no-console",
    "console.log(1);",
    "// oxlint-disable-next-line no-console -- the CLI prints its answer",
    "console.log(2);",
    "// The CLI prints its answer.",
    "// eslint-disable-next-line no-console",
    "console.log(3);",
    "// oxlint-enable no-console",
    "// @ts-expect-error",
    "const a: number = '';",
    "// @ts-expect-error: the generated types lag behind the API",
    "const b: number = '';",
    "// @ts-ignore -",
    "const c = 1;",
    "// The API sends a string here until version 3.",
    "// @ts-expect-error",
    "const d: number = '';",
  ].join("\n");
  const found = context(source);
  rules.rules["require-suppression-reason"].create(found).Program();
  expect(found.reported.sort((x, y) => x - y)).toEqual([1, 9, 13]);
});
