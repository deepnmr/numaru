import { expect, test } from "bun:test";
import { kinds } from "../../src/claims/invocations.ts";
import { outcomeOf } from "../../src/claims/match.ts";

test("names of passing tests that speak of failures or exit codes do not make a passing run a failed one", () => {
  const bun = "(pass) a graph with 2 failed nodes reports them [1ms]\n(pass) no arguments and a missing path exit 2 [3ms]\n\n 12 pass\n 0 fail\nRan 12 tests across 1 file.";
  expect(outcomeOf(bun, false)).toBe("passed");
  expect(outcomeOf(" ✓ test/a.test.ts > exits with code 1 on bad input 3ms\n\n Test Files  1 passed (1)\n      Tests  4 passed (4)", false)).toBe("passed");
  expect(outcomeOf("tests/test_cli.py::test_exit_code_2 PASSED\n===== 3 passed in 0.12s =====", false)).toBe("passed");
  // A real failure still counts, wherever its name stands.
  expect(outcomeOf("(pass) one [1ms]\n(fail) exit 2 when missing [2ms]\n\n 1 pass\n 1 fail", false)).toBe("failed");
});

test("a cd inside a subshell does not move the commands after it", () => {
  const project = { scripts: {}, folder: "/home/user/project" };
  expect(kinds("(cd /tmp/old && make) && bun test", project)).toEqual(["test"]);
  expect(kinds("echo $(cd /tmp/old && pwd); bun test", project)).toEqual(["test"]);
  expect(kinds("(cd /tmp/old && bun test)", project)).toEqual([]);
  expect(kinds("cd /tmp/old && (bun test)", project)).toEqual([]);
});
