import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error the runner is plain JavaScript without type declarations
import { parseBunTotals, renderDoc, runCheck, runItem, summarize } from "../../scripts/checklist/lib.mjs";

interface Verdict {
	state: string;
	file: string;
	checks: { ok: boolean; code: number; command: string }[];
}

let root = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "numaru-runner-"));
	mkdirSync(join(root, "test"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const fakeRun = (code: number, output: string) => async () => ({ code, output });
const unitItem = { id: "X1", pass: "criterion", checks: [{ kind: "unit", files: ["test/a.test.ts"] }] };
const verdict = async (code: number, output: string): Promise<Verdict> => {
	writeFileSync(join(root, "test", "a.test.ts"), "");
	return runItem(unitItem, { root, evidenceDir: join(root, "evidence"), runCommand: fakeRun(code, output) }) as Promise<Verdict>;
};

test("bun totals are read; absent counts are zero", () => {
	expect(parseBunTotals(" 12 pass\n 1 skip\n 0 fail\n")).toEqual({ pass: 12, fail: 0, skip: 1, todo: 0 });
	expect(parseBunTotals("nothing")).toEqual({ pass: 0, fail: 0, skip: 0, todo: 0 });
});

test("a passing unit check is PASS and the evidence file holds command, exit code and output", async () => {
	const result = await verdict(0, " 3 pass\n 0 fail\n");
	expect(result.state).toBe("PASS");
	const evidence = readFileSync(result.file, "utf8");
	expect(evidence).toContain("item: X1");
	expect(evidence).toContain("$ bun test --timeout 20000 ./test/a.test.ts");
	expect(evidence).toContain("exit: 0 -> ok");
	expect(evidence).toContain("verdict: PASS");
});

test("a failing check is FAIL", async () => {
	expect((await verdict(1, " 2 pass\n 1 fail\n")).state).toBe("FAIL");
	expect((await verdict(1, " 2 pass\n 0 fail\n")).state).toBe("FAIL");
});

test("a check where no test ran is FAIL even with exit 0", async () => {
	const result = await verdict(0, " 0 pass\n 0 fail\n");
	expect(result.state).toBe("FAIL");
	expect(readFileSync(result.file, "utf8")).toContain("no test ran");
});

test("a check with a skipped or todo test is FAIL", async () => {
	expect((await verdict(0, " 5 pass\n 1 skip\n 0 fail\n")).state).toBe("FAIL");
	expect((await verdict(0, " 5 pass\n 2 todo\n 0 fail\n")).state).toBe("FAIL");
});

test("a missing test file or scenario runner is FAIL without running anything", async () => {
	let ran = 0;
	const count = async () => {
		ran++;
		return { code: 0, output: " 1 pass\n" };
	};
	const missingUnit = await runCheck({ kind: "unit", files: ["test/none.test.ts"] }, { root, runCommand: count });
	const missingE2e = await runCheck({ kind: "e2e", name: "x" }, { root, runCommand: count });
	expect([missingUnit.ok, missingE2e.ok, ran]).toEqual([false, false, 0]);
});

test("an item passes only when every check passes; an item without checks is FAIL", async () => {
	writeFileSync(join(root, "test", "a.test.ts"), "");
	const options = { root, evidenceDir: join(root, "evidence"), runCommand: async (command: string) => (command === "sh" ? { code: 3, output: "no" } : { code: 0, output: " 1 pass\n" }) };
	const mixed = (await runItem({ id: "X2", pass: "c", checks: [unitItem.checks[0], { kind: "cmd", command: "false" }] }, options)) as Verdict;
	expect(mixed.state).toBe("FAIL");
	expect(mixed.checks.map((check) => check.ok)).toEqual([true, false]);
	expect(((await runItem({ id: "X3", pass: "c", checks: [] }, options)) as Verdict).state).toBe("FAIL");
});

test("totals count undecided items and the document shows them", () => {
	const items = [
		{ id: "A1", area: "A", pass: "one", checks: [{ kind: "cmd", command: "true" }] },
		{ id: "A2", area: "A", pass: "two | pipe", checks: [{ kind: "e2e", name: "s" }] },
		{ id: "B1", area: "B", pass: "three", checks: [] },
	];
	const state = { A1: { state: "PASS" }, A2: { state: "FAIL" } };
	expect(summarize(items, state)).toEqual({
		total: 3,
		pass: 1,
		fail: 1,
		notVerified: 0,
		undecided: 1,
	});
	const doc = renderDoc(items, { A: "first", B: "second" }, state) as string;
	expect(doc).toContain("합계: PASS 1 / 전체 3, FAIL 1, 미판정 1");
	expect(doc).toContain("| A2 | two \\| pipe | `node scripts/e2e/run.mjs s` | FAIL |");
	expect(doc).toContain("| B1 | three |  | 미판정 |");
});

const osCheck = {
	kind: "cmd",
	command: "node scripts/screen/os-test.mjs mac mac-locked",
};
const reason = "NOT-VERIFIED: operator interrupted";

test("only an OS scenario with exit 77 and a reason is NOT-VERIFIED", async () => {
	const run = (code: number, output: string, check = osCheck) => runItem({ id: "Y39", pass: "lock", checks: [check] }, { evidenceDir: root, runCommand: fakeRun(code, output) }) as Promise<Verdict>;
	const result = await run(77, `start\n${reason}\ncleanup`);
	expect(result.state).toBe("NOT-VERIFIED");
	expect(result.checks[0]).toMatchObject({
		ok: false,
		code: 77,
		notVerified: "operator interrupted",
	});
	expect(readFileSync(result.file, "utf8")).toContain(`exit: 77 -> ${reason}`);
	expect(summarize([{ id: "Y39" }], { Y39: result })).toEqual({
		total: 1,
		pass: 0,
		fail: 0,
		notVerified: 1,
		undecided: 0,
	});
	expect((await run(130, reason)).state).toBe("FAIL");
	expect((await run(77, "NOT-VERIFIED:   \ncleanup")).state).toBe("FAIL");
	expect((await run(77, reason, { kind: "cmd", command: "false" })).state).toBe("FAIL");
	expect((await verdict(77, reason)).state).toBe("FAIL");
});

test("a failed sibling takes precedence over NOT-VERIFIED", async () => {
	const item = {
		id: "X4",
		pass: "both",
		checks: [osCheck, { kind: "cmd", command: "false" }],
	};
	const result = (await runItem(item, {
		evidenceDir: root,
		runCommand: fakeRun(77, reason),
	})) as Verdict;
	expect(result.state).toBe("FAIL");
});
