#!/usr/bin/env node
// node scripts/gen-docs.mjs --write | --print-config | --print-surface
// docs/CONFIG.md comes from the settings schema of the features; docs/SURFACE.md from what the features register.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { features } from "../src/features.ts";
import { composeSettings } from "../src/shared.ts";
import { createFake } from "../test/support/fake-api.ts";
import { repoRoot } from "./lib/run.mjs";

// A tool that depends on this key must not come and go in the documents with the computer they are made on.
delete process.env.XAI_API_KEY;

function settingRows(schema, defaults, prefix = "") {
	const rows = [];
	for (const [key, value] of Object.entries(schema.properties ?? {})) {
		const path = prefix === "" ? key : `${prefix}.${key}`;
		const fallback = defaults?.[key];
		if (value.type === "object" && value.properties !== undefined) {
			rows.push(...settingRows(value, fallback, path));
			continue;
		}
		const bounds = [];
		for (const bound of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) if (value[bound] !== undefined) bounds.push(`${bound} ${value[bound]}`);
		if (value.enum !== undefined) bounds.push(`one of ${value.enum.join(", ")}`);
		const type = value.type === "array" ? `array of ${value.items?.type ?? "values"}` : value.type === "object" ? "object (free keys)" : String(value.type ?? "any");
		rows.push(`| \`${path}\` | ${type} | \`${JSON.stringify(fallback ?? null)}\` | ${bounds.join("; ")} | ${String(value.description ?? "").replaceAll("|", "\\|")} |`);
	}
	return rows;
}

export function configDoc() {
	const { schema, defaults } = composeSettings(features);
	return [
		"# 설정 (CONFIG)",
		"",
		"이 문서는 코드의 설정 스키마에서 만든다(`node scripts/gen-docs.mjs --write`). 손으로 고치지 않는다.",
		"설정 파일은 `~/.numaru/agent/layer-data/numaru/settings.json` 이다. 스키마에 안 맞는 값은 그 값만 빼고 쓰며 세션을 시작할 때 알린다. 세션이 도는 동안 틀린 값이 새로 생기면 바꾸기 전의 설정을 계속 쓴다. `nmr doctor` 가 틀린 키를 모두 보여 준다.",
		"",
		"| 키 | 형식 | 기본값 | 범위 | 뜻 |",
		"|---|---|---|---|---|",
		...settingRows(schema, defaults),
		"",
	].join("\n");
}

export function surface() {
	const fake = createFake(...features);
	try {
		return {
			tools: [...fake.tools.values()].map((tool) => ({ name: tool.name, description: tool.description.split("\n")[0], deferred: tool.exposure === "deferred" })).sort((a, b) => a.name.localeCompare(b.name)),
			commands: [...fake.commands.entries()].map(([name, command]) => ({ name, description: command.description ?? "" })).sort((a, b) => a.name.localeCompare(b.name)),
			flags: [...fake.flags.keys()].sort(),
			wakeSources: [...fake.wakeSources.keys()].sort(),
		};
	} finally {
		fake.dispose();
	}
}

export function surfaceDoc() {
	const found = surface();
	const cell = (text) => text.replaceAll("|", "\\|");
	return [
		"# numaru 가 더하는 것 (SURFACE)",
		"",
		"이 문서는 기능들이 실제로 등록하는 이름에서 만든다(`node scripts/gen-docs.mjs --write`). 손으로 고치지 않는다.",
		"엔진의 내장 도구(read, bash, edit, write 등)와 내장 명령은 여기에 없다.",
		"",
		"## 모델이 쓰는 도구",
		"",
		"`*` 가 붙은 도구는 처음에는 싣지 않는다. 모델이 `tool_search` 로 찾으면 그 세션에 실린다.",
		"",
		"| 이름 | 설명 |",
		"|---|---|",
		...found.tools.map((tool) => `| \`${tool.name}\`${tool.deferred ? " *" : ""} | ${cell(tool.description)} |`),
		"",
		"xAI 가 연결됐을 때만 X 의 글을 찾는 도구 x_search 와 그 스킬이 더 있다.",
		"",
		"## 사용자가 쓰는 명령",
		"",
		"| 이름 | 설명 |",
		"|---|---|",
		...found.commands.map((command) => `| \`/${command.name}\` | ${cell(command.description)} |`),
		"",
		"## 실행 플래그",
		"",
		found.flags.length === 0 ? "없음." : found.flags.map((flag) => `- \`--${flag}\``).join("\n"),
		"",
		"## 밖에서 깨우는 출처",
		"",
		found.wakeSources.length === 0 ? "없음." : found.wakeSources.map((source) => `- \`${source}\``).join("\n"),
		"",
	].join("\n");
}

const args = process.argv.slice(2);
if (args.includes("--print-config")) console.log(configDoc());
else if (args.includes("--print-surface")) console.log(surfaceDoc());
else if (args.includes("--print-surface-json")) console.log(JSON.stringify(surface()));
else if (args.includes("--write")) {
	writeFileSync(join(repoRoot, "docs", "CONFIG.md"), `${configDoc()}\n`);
	writeFileSync(join(repoRoot, "docs", "SURFACE.md"), `${surfaceDoc()}\n`);
	console.log("docs/CONFIG.md and docs/SURFACE.md written");
}
