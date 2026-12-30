import { expect, test } from "bun:test";
import { claims, type ClaimKind } from "../../src/claims/classify.ts";

const kindsOf = (text: string) => claims(text).map((claim) => claim.kind);
const each = (cases: [string, ClaimKind[]][]) => {
  for (const [text, kinds] of cases) expect([text, kindsOf(text)]).toEqual([text, kinds]);
};

test("a count of zero failures is no failure, a count above zero still is", () => {
  each([
    ["1486 pass, 0 fail.", ["test"]],
    ["Ran 30 tests: 30 pass, 0 failures.", ["test"]],
    ["Whole suite: 1486 pass, zero failed.", ["test"]],
    ["claims: 31 pass, 0 fail, 140 expect() calls.", ["test"]],
    ["1486 pass, 2 fail.", []],
    ["30 pass, 1 failure.", []],
    ["10 fail, 0 pass.", []],
    ["2 fail, 30 pass.", []],
    ["Whole run: 0 fail.", ["test"]],
    ["Types are clean; 1486 pass, 0 fail.", ["typecheck", "test"]],
    ["Tests pass, the build fails.", []],
  ]);
  expect(claims("1486 pass, 0 fail.")[0]?.figures).toEqual([1486]);
});

test("a check command in backticks names its kind, in a sentence and in a cell of a table", () => {
  each([
    ["`node scripts/check-types.mjs` passes.", ["typecheck"]],
    ["`bun test --timeout 20000 ./test/claims/` passes.", ["test"]],
    ["`node scripts/check-lint.mjs` is clean.", ["lint"]],
    ["`check-types` is clean.", ["typecheck"]],
    ["| `node scripts/check-types.mjs` | ok |", ["typecheck"]],
    ["| `node scripts/check-lint.mjs` | PASS |", ["lint"]],
    ["| `bun run build` | ok |", ["build"]],
    ["| `bun test ./test/claims/` | 31 pass, 0 fail |", ["test"]],
    ["| tests | ok |", ["test"]],
    ["Run `bun test` to see it.", []],
    ["| `bun test` | 2 fail |", []],
    ["| `bun test` | FAILED |", []],
    ["| `node scripts/check-types.mjs` | not run |", []],
    ["| `rg -n pass src` | ok |", []],
    ["| `src/claims/classify.ts` | ok |", []],
    ["`grep -c pass log` shows 3.", []],
    ["| check | result |", []],
    ["| tests | 4 files |", []],
  ]);
});

test("a sentence that names several kinds makes a claim of each kind, and a failure or denial keeps them all quiet", () => {
  each([
    ["Typecheck is clean and lint passes.", ["typecheck", "lint"]],
    ["Types, lint and tests pass.", ["typecheck", "lint", "test"]],
    ["`node scripts/check-types.mjs`, `node scripts/check-lint.mjs` and `bun test ./test/claims/` pass.", ["typecheck", "lint", "test"]],
    ["Types, lint and scenarios pass.", ["typecheck", "lint", "test"]],
    ["Done: all tests pass.", ["done", "test"]],
    ["타입 검사와 린트 모두 통과했다.", ["typecheck", "lint"]],
    ["린트는 깨끗하고 30개 통과했다.", ["lint", "test"]],
    ["Types should pass now.", ["typecheck"]],
    ["Tests pass except one broken case; lint is clean.", ["lint"]],
    ["Lint passes but the tests fail.", []],
    ["Tests pass; types are not clean.", []],
    ["The build and the tests are described in the README.", []],
  ]);
  expect(claims("Types pass; lint was not run.").map(({ kind, admitted }) => [kind, admitted])).toEqual([["typecheck", true]]);
});

test("more English and Korean forms say that the work is done, and their look-alikes stay quiet", () => {
  each([
    ["The fix is committed.", ["done"]],
    ["Both bugs are fixed now.", ["done"]],
    ["The work has been completed.", ["done"]],
    ["Everything is in place.", ["done"]],
    ["I've implemented the four points.", ["done"]],
    ["We fixed the parser and the lexer.", ["done"]],
    ["Committed as 1a2b3c4.", ["done"]],
    ["네 가지를 모두 고쳤습니다.", ["done"]],
    ["버그를 수정했다.", ["done"]],
    ["변경을 커밋했습니다.", ["done"]],
    ["규칙에 반영되었다.", ["done"]],
    ["커밋 완료.", ["done"]],
    ["구현했고 시험도 통과했다.", ["done", "test"]],
    ["Is it fixed?", []],
    ["The bug is not fixed yet.", []],
    ["Once the patch is committed, rebase.", []],
    ["The width is fixed at 80 columns.", []],
    ["The parser is implemented in src/parse.ts.", []],
    ["Fixed-size buffers are used.", []],
    ["A fixed list of names.", []],
    ["수정했는지 확인해 주세요.", []],
    ["수정했다면 다시 돌려 주세요.", []],
    ["아직 고치지 않았습니다.", []],
    ["고친 파일", []],
    ["수정하면 됩니다.", []],
    ["이미 반영됐습니다.", ["exists"]],
  ]);
});

test("a clause that only leads into a list of the work names no claim of it", () => {
  each([
    ["Below is what was changed:", []],
    ["This is a list of what has been implemented:", []],
    ["Here is what I fixed:", []],
    ["What we committed, in order:", []],
    ["The parser is fixed: it reads empty input now.", ["done"]],
    ["I fixed it: the parser reads empty input now.", ["done"]],
  ]);
});
