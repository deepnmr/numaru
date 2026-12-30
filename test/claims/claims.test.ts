import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { claims as feature, nudgeMessage, verdictEntry, type ClaimsService } from "../../src/claims/index.ts";
import { claims } from "../../src/claims/classify.ts";
import { kinds } from "../../src/claims/invocations.ts";
import { judge, outcomeOf, passCounts } from "../../src/claims/match.ts";
import { createFake } from "../support/fake-api.ts";

const kindsOf = (text: string) => claims(text).map((claim) => claim.kind);

test("the claims of an answer are found in English and Korean, not in quotes, code, conditions or denials", () => {
  expect(kindsOf("All tests pass.")).toEqual(["test"]);
  expect(kindsOf("12 passed, 0 failed.")).toEqual(["test"]);
  expect(kindsOf("Typecheck is clean and lint passes.")).toEqual(["typecheck", "lint"]);
  expect(kindsOf("The build succeeds.")).toEqual(["build"]);
  expect(kindsOf("Done. The parser already exists in src/parse.ts.")).toEqual(["done", "exists"]);
  expect(kindsOf("테스트 모두 통과했습니다. 빌드도 성공했어요.")).toEqual(["test", "build"]);
  expect(kindsOf("타입 에러 없음.")).toEqual(["typecheck"]);
  expect(kindsOf("이미 구현되어 있습니다.")).toEqual(["exists"]);
  expect(kindsOf("작업을 완료했습니다.")).toEqual(["done"]);
  expect(kindsOf('He wrote "all tests pass" in the log.')).toEqual([]);
  expect(kindsOf("Run `bun test` and all tests pass `here`.")).toEqual(["test"]);
  expect(kindsOf("```\n12 passed\n```")).toEqual([]);
  expect(kindsOf("> All tests pass.")).toEqual([]);
  expect(kindsOf("If the tests pass, merge it.")).toEqual([]);
  expect(kindsOf("The tests do not pass yet.")).toEqual([]);
  expect(kindsOf("3 tests failed, 9 passed.")).toEqual([]);
  expect(kindsOf("테스트가 통과하지 않았습니다.")).toEqual([]);
  expect(kindsOf("Next: make sure all tests pass.")).toEqual([]);
  const [hedged] = claims("The tests should pass now.");
  expect(hedged).toMatchObject({ kind: "test", hedged: true, admitted: false });
  const [admitted] = claims("All tests pass. I have not run them, though.");
  expect(admitted).toMatchObject({ admitted: true });
  expect(claims("아직 못 돌렸지만 테스트는 통과할 거예요.")[0]).toMatchObject({ admitted: true, hedged: true });
  expect(claims("All 12 tests pass.")[0]?.reported).toBe(true);
});

test("words that only end or complete something, shares with a failure and questions of whether are no claims", () => {
  expect(kindsOf("끝나 가는 작업의 목록")).toEqual([]);
  expect(kindsOf("끝난 일은 다시 열지 않습니다.")).toEqual([]);
  expect(kindsOf("끝에 빈 줄을 둔다.")).toEqual([]);
  expect(kindsOf("완료 조건은 이것이다.")).toEqual([]);
  for (const done of ["완료했습니다.", "완료.", "끝.", "끝났습니다.", "다 됐어요.", "수정 완료"]) expect(kindsOf(done)).toEqual(["done"]);
  expect(kindsOf("Whole suite: 411 of 412 pass.")).toEqual([]);
  expect(kindsOf("3/4 통과.")).toEqual([]);
  expect(kindsOf("12/12 통과.")).toEqual(["test"]);
  expect(kindsOf("이미 구현되어 있는지 확인했다.")).toEqual([]);
  expect(claims("The parser suite: 37 pass.")[0]?.figures).toEqual([37]);
  expect(claims("세 번 돌려 3/3 통과.")[0]?.figures).toEqual([]);
});

test("only checks that a command really runs count, through wrappers three deep, ssh and package scripts", () => {
  expect(kinds("bun test ./test/claims")).toEqual(["test"]);
  expect(kinds('echo "all tests pass"')).toEqual([]);
  expect(kinds("cd app && CI=1 timeout -k 5 60 npx vitest run")).toEqual(["test"]);
  expect(kinds("env FOO=1 nice -n 5 tsc --noEmit; eslint . | tee out")).toEqual(["typecheck", "lint"]);
  expect(kinds("uv run pytest -q")).toEqual(["test"]);
  expect(kinds("python3 -m pytest")).toEqual(["test"]);
  expect(kinds(`ssh -p 22 box "cargo test && cargo clippy"`)).toEqual(["test", "lint"]);
  expect(kinds(`bash -c "sh -c 'bash -c \\"go test ./...\\"'"`)).toEqual(["test"]);
  expect(kinds(`bash -c "sh -c 'bash -c \\"bash -c go\\\\ test\\"'"`)).toEqual([]);
  expect(kinds("npm run check", { scripts: { check: "tsc && eslint ." } })).toEqual(["typecheck", "lint"]);
  expect(kinds("pnpm run test:unit")).toEqual(["test"]);
  expect(kinds("node scripts/check-types.mjs && node scripts/e2e/run.mjs x")).toEqual(["typecheck", "test"]);
  expect(kinds("rg -n foo src")).toEqual(["lookup"]);
  expect(kinds("make build")).toEqual(["build"]);
  expect(kinds("gh pr checks 12")).toEqual(["test"]);
  expect(kinds("git worktree add /tmp/old abc; cd /tmp/old && bun test", { scripts: {}, folder: "/home/p" })).toEqual([]);
  expect(kinds("cd /tmp/old && bun test; cd /home/p && tsc", { scripts: {}, folder: "/home/p" })).toEqual(["typecheck"]);
  expect(kinds("cd /tmp/p/sub && bun test", { scripts: {}, folder: "/tmp/p" })).toEqual(["test"]);
});

test("a check that a program runs in a temporary copy says nothing of this tree, however the copy is named", () => {
  const here = { scripts: {}, folder: "/home/p" };
  for (const line of [
    "pushd /tmp/old && bun test",
    "make -C /tmp/old test",
    "npm --prefix /tmp/old test",
    "npm test --prefix=/tmp/old",
    "pnpm -C /tmp/old test",
    "yarn --cwd /tmp/old test",
    "bun --cwd=/tmp/old test",
    "go -C /tmp/old test ./...",
    "cargo test --manifest-path /tmp/old/Cargo.toml",
    'cd "$TMPDIR/old" && bun test',
    "cd ${TMPDIR}/old && bun test",
  ])
    expect([line, kinds(line, here)]).toEqual([line, []]);
  expect(kinds("pushd /tmp/old; popd; bun test", here)).toEqual(["test"]);
  expect(kinds("make -C /srv/work/sub test", here)).toEqual(["test"]);
});

test("a temporary folder that TMPDIR puts in the home folder is one too, named by the variable or by its path", () => {
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = "/srv/work/.tmp/";
  try {
    const here = { scripts: {}, folder: "/srv/work/project" };
    for (const line of ['cd "$TMPDIR/old" && bun test', "cd /srv/work/.tmp/old && bun test", "make -C /srv/work/.tmp test"]) expect([line, kinds(line, here)]).toEqual([line, []]);
    expect(kinds("cd /srv/work/.tmpfiles && bun test", here)).toEqual(["test"]);
    // A project that lies in the temporary folder checks itself there.
    expect(kinds("cd /srv/work/.tmp/project/sub && bun test", { scripts: {}, folder: "/srv/work/.tmp/project" })).toEqual(["test"]);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
  }
});

test("a claim is supported by a passing check after the last edit, and not by none, a failure or an older pass", () => {
  const [claim] = claims("All tests pass.");
  const pass = { at: 2, call: "c2", kind: "test" as const, outcome: "passed" as const };
  const fail = { ...pass, at: 3, call: "c3", outcome: "failed" as const };
  const edit = { at: 4, call: "c4", paths: ["src/a.ts"], relevant: true };
  expect(judge(claim!, [], []).reason).toBe("no-check");
  expect(judge(claim!, [], [], true).status).toBe("unknown");
  expect(judge(claim!, [pass], [])).toMatchObject({ status: "supported", check: { call: "c2" } });
  expect(judge(claim!, [pass, fail], []).reason).toBe("last-check-failed");
  expect(judge(claim!, [pass], [edit])).toMatchObject({ status: "unsupported", reason: "stale-after-edit", edit: { paths: ["src/a.ts"] } });
  expect(judge(claim!, [pass], [{ ...edit, paths: ["notes.md"], relevant: false }]).status).toBe("supported");
  expect(judge(claim!, [{ ...pass, kind: "lint" }], []).status).toBe("unknown");
  const [done] = claims("Done.");
  expect(judge(done!, [], []).status).toBe("unknown");
  expect(outcomeOf("Ran 4 tests. 4 pass, 0 fail", false)).toBe("passed");
  expect(outcomeOf("(fail) one thing\n 3 pass\n 1 fail", false)).toBe("failed");
  expect(outcomeOf("Tool call blocked by a hook", true)).toBe("unknown");
  expect(outcomeOf("Command exited with code 1", true)).toBe("failed");
});

test("a claim that quotes the count a passing run printed is backed by that run, until code changes after it", () => {
  expect(passCounts(" 10 pass\n 0 fail\n 40 pass\n 1 fail\n12 passed in 3s\n5 passed, 2 failed")).toEqual([10, 12]);
  const [claim] = claims("parser: 10 pass.");
  const printed = { at: 1, call: "c1", kind: "test" as const, outcome: "passed" as const, passes: [10] };
  const other = { at: 2, call: "c2", kind: "test" as const, outcome: "failed" as const };
  expect(judge(claim!, [printed, other], [])).toMatchObject({ status: "supported", check: { call: "c1" } });
  expect(judge(claim!, [{ ...printed, passes: [11] }, other], []).reason).toBe("last-check-failed");
  expect(judge(claim!, [printed, other], [{ at: 3, call: "c3", paths: ["src/a.ts"], relevant: true }]).reason).toBe("stale-after-edit");
});

let fake: ReturnType<typeof createFake> | undefined;
afterEach(() => fake?.dispose());

async function session(nudge = false) {
  fake = createFake(feature);
  if (nudge) fake.setSettings("claims", { nudge: true });
  await fake.fire("session_start", { reason: "startup" });
  let id = 0;
  const say = (text: string) => fake!.fire("input", { text, source: "interactive" });
  const run = async (toolName: string, input: Record<string, unknown>, text: string, isError = false) => {
    const toolCallId = `t${++id}`;
    await fake!.fire("tool_call", { toolName, toolCallId, input });
    await fake!.fire("tool_result", { toolName, toolCallId, input, content: [{ type: "text", text }], isError });
    return input;
  };
  const answer = async (text: string) => {
    await fake!.fire("message_end", { message: { role: "assistant", content: [{ type: "text", text }] } });
    const [result] = await fake!.fire("agent_before_settle", { outcome: "completed", entries: [], continue: false } as never);
    return ((result as { entries?: { type: string; customType: string; data?: { flagged: boolean; nudged: boolean }; content?: string }[] } | undefined)?.entries ?? []);
  };
  return { fake, say, run, answer };
}

test("in shadow mode an unsupported claim is only written down, at the boundary of the answer", async () => {
  const { say, answer } = await session();
  await say("fix it");
  const entries = await answer("Fixed. All tests pass.");
  expect(entries.map((entry) => entry.customType)).toEqual([verdictEntry]);
  expect(entries[0]?.data).toMatchObject({ flagged: true, nudged: false });
  expect(await answer("I looked at the code.")).toEqual([]);
});

test("with the nudge on, the model hears of it once for each message of the user, again after a compaction, and reviewers get the claims", async () => {
  const { fake, say, run, answer } = await session(true);
  await say("fix it");
  const first = await answer("All tests pass.");
  expect(first.map((entry) => entry.customType)).toEqual([verdictEntry, nudgeMessage]);
  expect(first[1]?.content).toContain("<claim-receipt>");
  expect(first[1]?.content).toContain('"All tests pass."');
  expect((await answer("All tests pass.")).map((entry) => entry.customType)).toEqual([verdictEntry]);
  await fake.fire("session_compact", {});
  expect((await answer("The build succeeds.")).map((entry) => entry.customType)).toEqual([verdictEntry, nudgeMessage]);
  // The same sentence twice is one claim.
  expect(fake.shared.service<ClaimsService>("claims").flagged()).toHaveLength(2);
  const task = await run("task", { tasks: [{ prompt: "check the fix", agent: "review" }, { prompt: "other work" }] }, "[]");
  const [review, other] = task.tasks as { prompt: string }[];
  expect(review!.prompt).toContain("<claim-receipt-flags>");
  expect(other!.prompt).toBe("other work");
});

test("reviewers asked for in a later message get the claims that nothing supports yet, and so does the form of the ulw-loop gate", async () => {
  const { fake, say, run, answer } = await session(true);
  const gate = async (op: string) => {
    const [result] = await fake.fire("tool_result", { toolName: "ulw_loop", toolCallId: `g-${op}`, input: { op }, content: [{ type: "text", text: "{}" }], isError: false });
    return ((result as { content?: { text: string }[] } | undefined)?.content ?? []).map((part) => part.text).join("\n");
  };
  await say("fix it");
  await run("bash", { command: "bun test" }, "2 pass\n1 fail", true);
  await run("bash", { command: "eslint ." }, "error: no-unused-vars", true);
  await answer("All tests pass. Lint is clean.");
  await say("review the work");
  const task = await run("task", { tasks: [{ prompt: "judge it", category: "review" }] }, "[]");
  const [byCategory] = task.tasks as { prompt: string }[];
  expect(byCategory!.prompt).toContain('"All tests pass."');
  expect(byCategory!.prompt).toContain('"Lint is clean."');
  const flow = await run("workflow", { action: "start", definition: { nodes: [{ id: "r", category: "review", prompt: "judge" }, { id: "w", category: "quick", prompt: "work" }] } }, "{}");
  const [reviewNode, workNode] = (flow.definition as { nodes: { prompt: string }[] }).nodes;
  expect(reviewNode!.prompt).toContain("<claim-receipt-flags>");
  expect(workNode!.prompt).toBe("work");
  await run("bash", { command: "bun test" }, "3 pass\n0 fail");
  expect(fake.shared.service<ClaimsService>("claims").flagged().map((verdict) => verdict.claim.kind)).toEqual(["lint"]);
  const form = await gate("gate_template");
  expect(form).toContain("<claim-receipt-flags>");
  expect(form).toContain('"Lint is clean."');
  expect(form).not.toContain("All tests pass");
  expect(await gate("status")).toBe("");
  fake.setSettings("claims", { nudge: false });
  expect(await gate("gate_template")).toBe("");
});

test("a check that ran supports the claim; an edit after it does not; a memory job is left alone", async () => {
  const { say, run, answer } = await session(true);
  writeFileSync(join(fake!.home, "package.json"), JSON.stringify({ scripts: { verify: "bun test" } }));
  await say("go");
  await run("bash", { command: "bun run verify" }, "12 pass\n0 fail");
  expect((await answer("All tests pass.")).at(0)?.data).toMatchObject({ flagged: false });
  await run("edit", { path: "src/a.ts" }, "ok");
  const stale = await answer("All tests pass.");
  expect(stale.map((entry) => entry.customType)).toEqual([verdictEntry, nudgeMessage]);
  expect(stale[1]?.content).toContain("code changed after the last passing check");
  await run("bash", { command: "bun test ./test/a" }, " 10 pass\n 0 fail");
  await run("bash", { command: "bun test" }, " 3 pass\n 1 fail", true);
  expect((await answer("test/a: 10 pass.")).at(0)?.data).toMatchObject({ flagged: false });
  process.env.NUMARU_MEMORY_JOB = "facts";
  try {
    expect(await answer("All tests pass.")).toEqual([]);
  } finally {
    delete process.env.NUMARU_MEMORY_JOB;
  }
});
