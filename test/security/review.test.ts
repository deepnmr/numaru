import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The script reads its options at import time, so give it the minimum it needs to load as a module.
process.argv.push("--out", "unused");
process.env.NUMARU_REVIEW_ENGINE_BIN ??= "unused";
process.env.NUMARU_REVIEW_HOME ??= "unused";
process.env.NUMARU_REVIEW_MODEL ??= "reviewer/model";
// @ts-expect-error the script is plain JavaScript without type declarations
const { parseAnswer, pieces } = await import("../../scripts/security/review.mjs");

test("a well-formed answer is read; a detail may hold pipes", () => {
	const parsed = parseAnswer("FINDING|HIGH|src/a.ts:10|Title|detail a|b|c\nFINDING|LOW|src/a.ts:20|Other|detail\nVERDICT: 2\n");
	expect(parsed.valid).toBe(true);
	expect(parsed.findings).toEqual([
		{ severity: "HIGH", where: "src/a.ts:10", title: "Title", detail: "detail a|b|c" },
		{ severity: "LOW", where: "src/a.ts:20", title: "Other", detail: "detail" },
	]);
	expect(parseAnswer("VERDICT: 0")).toEqual({ valid: true, reason: "", findings: [] });
});

test("answers that would lose findings are invalid, never read as zero findings", () => {
	const invalid = [
		"",
		"Here is my review:\nVERDICT: 0",
		"FINDING|HIGH|a:1|t|d",
		"FINDING|HIGH|a:1|t|d\nVERDICT: 2",
		"FINDING|HIGH|a:1|t|first line\nsecond line of the detail\nVERDICT: 1",
		"FINDING|URGENT|a:1|t|d\nVERDICT: 1",
		"FINDING|HIGH|a:1|only four\nVERDICT: 1",
	];
	for (const text of invalid) expect(parseAnswer(text).valid).toBe(false);
});

test("pieces cover every line once, keep line numbers and respect the size", () => {
	const dir = mkdtempSync(join(tmpdir(), "numaru-review-"));
	try {
		const file = join(dir, "sample.ts");
		const lines = Array.from({ length: 300 }, (_unused, index) => `const value${index} = ${index};`);
		writeFileSync(file, lines.join("\n"));
		const cut = pieces([file], 2000) as { id: string; from: number; to: number; text: string }[];
		expect(cut[0]?.id.endsWith("sample.ts#1")).toBe(true);
		expect(cut[1]?.id.endsWith("sample.ts#2")).toBe(true);
		expect(cut.length).toBeGreaterThan(3);
		expect(cut[0]?.from).toBe(1);
		expect(cut.at(-1)?.to).toBe(300);
		for (let index = 1; index < cut.length; index++) expect(cut[index]?.from).toBe((cut[index - 1]?.to ?? 0) + 1);
		for (const piece of cut) expect(piece.text.length).toBeLessThanOrEqual(2200);
		expect(cut[1]?.text).toContain(`${cut[1]?.from}: const value${(cut[1]?.from ?? 1) - 1} =`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
