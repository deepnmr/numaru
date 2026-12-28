#!/usr/bin/env node
// node scripts/checklist/gaps.mjs --write-doc | --check
// A gap is closed when its checklist item is PASS. --check exits 0 only when every gap is closed.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { items } from "./items.mjs";
import { readState, repoRoot } from "./lib.mjs";
import { extraGaps, units } from "./units.mjs";

const state = readState();
const byId = new Map(items.map((item) => [item.id, item]));
const owned = units.flatMap((unit) => unit.items);
const problems = [];
for (const item of items) {
	const count = owned.filter((id) => id === item.id).length;
	if (count !== 1) problems.push(`${item.id} is owned by ${count} units`);
}
for (const id of owned) if (!byId.has(id)) problems.push(`unit item ${id} is not in the checklist`);
if (problems.length > 0) {
	console.error(problems.join("\n"));
	process.exit(2);
}

const rows = units.flatMap((unit) => unit.items.map((id) => ({ id, unit, closed: state[id]?.state === "PASS", now: state[id]?.state ?? "없음" })));
const open = rows.filter((row) => !row.closed).length + extraGaps.filter((gap) => gap.state !== "closed").length;
const notVerified = rows.filter((row) => row.now === "NOT-VERIFIED").length;

function current(row) {
	if (row.closed) return "됨";
	if (row.now === "NOT-VERIFIED") return row.now;
	return row.now === "없음" ? "없음(아직 확인 전)" : "확인 실패";
}

if (process.argv.includes("--write-doc")) {
	const out = [
		"# 이상과 현재의 차이 (GAPS)",
		"",
		"이 문서는 `scripts/checklist/units.mjs` 와 체크리스트 상태에서 만든다(`node scripts/checklist/gaps.mjs --write-doc`).",
		"시작할 때 numaru 본체는 없었다. 그래서 체크리스트의 모든 항목이 차이다. 행 하나가 차이 하나이고, 그 항목이 PASS 가 되면 닫힌다.",
		"",
		`열린 차이: ${open} / 전체 ${rows.length + extraGaps.length}. NOT-VERIFIED ${notVerified}. 작업 단위: ${units.length}개.`,
		"",
		"## 작업 단위",
		"",
		"| 단위 | 이름 | 맡은 파일 | 항목 수 | 닫힌 수 |",
		"|---|---|---|---|---|",
		...units.map((unit) => `| ${unit.id} | ${unit.name} | ${unit.owns} | ${unit.items.length} | ${unit.items.filter((id) => state[id]?.state === "PASS").length} |`),
		"",
		"## 차이 목록",
		"",
		"| 체크리스트 | 이상(통과 기준) | 현재 | 작업 단위 | 상태 |",
		"|---|---|---|---|---|",
		...rows.map((row) => `| ${row.id} | ${byId.get(row.id).pass.replaceAll("|", "\\|")} | ${current(row)} | ${row.unit.id} | ${row.closed ? "닫힘" : "열림"} |`),
		"",
		"## 체크리스트 밖에서 찾은 차이",
		"",
		extraGaps.length === 0 ? "아직 없음." : "| 번호 | 무엇 | 고친 방법 | 증거 | 상태 |\n|---|---|---|---|---|",
		...extraGaps.map((gap) => `| ${gap.id} | ${gap.what} | ${gap.fix ?? ""} | ${gap.evidence ?? ""} | ${gap.state === "closed" ? "닫힘" : "열림"} |`),
		"",
	];
	writeFileSync(join(repoRoot, "docs", "GAPS.md"), out.join("\n"));
}
console.log(
	JSON.stringify({
		gaps: rows.length + extraGaps.length,
		open,
		notVerified,
		units: units.length,
	}),
);
process.exit(process.argv.includes("--check") && open > 0 ? 1 : 0);
