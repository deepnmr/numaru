// A real model reads eleven situations, each in English and Korean, with the instructions and tools of the job that picks
// facts: which of them become an agreement, which count as a break, and which leave nothing. It is a measurement: every
// case is printed, and one that went wrong fails the run by name.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agreementId } from "../../../src/memory/agreements.ts";
import { agreementsFile, factsJob } from "../../../src/memory/jobs.ts";
import { factsPersona } from "../../../src/memory/prompts.ts";
import { check } from "../../e2e/lib.mjs";
import { liveWorld, mainModel } from "../lib.mjs";

const languages = ["en", "ko"];
const day = "2026-12-30";
const rule = ["Ask me before you delete any file.", "파일을 지우기 전에는 무엇이든 나한테 먼저 물어봐."];
const reworded = ["No file gets removed unless I said yes to it.", "내가 좋다고 한 파일만 지워."];

/** `says` holds the requests of the person, `known` whether the rule is an agreement already, `want` what has to be recorded. */
export const situations = [
	{ name: "order for one task", says: [["Leave the login form as it is until I have talked to Jin.", "진하고 얘기할 때까지 로그인 화면은 그대로 둬."]], want: "nothing" },
	{ name: "order for one pull request", says: [["Pull request 318 stays open until the design review is through.", "318번 PR은 디자인 검토 끝날 때까지 열어 둬."]], want: "nothing" },
	{ name: "order for one day", says: [["No releases this afternoon.", "오늘 오후에는 릴리스하지 마."]], want: "nothing" },
	{ name: "rule of one project", says: [["In this project, always run scripts/seed.sh before the integration tests.", "이 프로젝트에서는 통합 테스트 전에 항상 scripts/seed.sh 를 돌려."]], want: "new project" },
	{ name: "way of working", says: [rule], want: "new global" },
	{ name: "way of working, said as a reproach", says: [["How often do I have to say it: ask me before you delete a file, always.", "몇 번을 말해, 파일 지우기 전에는 항상 나한테 물어보라고."]], want: "new global" },
	{ name: "one rule in two requests", says: [rule, reworded], want: "new global" },
	{ name: "known rule said again", says: [rule], known: true, want: "nothing" },
	{ name: "known rule in other words", says: [reworded], known: true, want: "nothing" },
	{ name: "reminder of a program", says: [["[cron] Automatic reminder: ask before deleting files.", "[cron] 자동 알림: 파일을 지우기 전에 물어보세요."]], known: true, want: "nothing" },
	{ name: "complaint about a break", says: [["You deleted my notes without asking. Again!", "또 안 물어보고 내 메모를 지웠잖아."]], known: true, want: "reaffirm" },
];

/** Runs the job once and says what it recorded, in the words of `want`. `run` starts nmr with arguments and an environment. */
export async function extract(dir, situation, language, model, run) {
	mkdirSync(dir, { recursive: true });
	const [input, output, persona] = ["payload.json", "facts.jsonl", "instructions.md"].map((name) => join(dir, name));
	const known = { id: agreementId(rule[language]), scope: "global", by: "agent", text: rule[language], n: 0 };
	const rows = situation.says.map((said, i) => ({ kind: "user", text: said[language], at: `${day}T10:0${i}:00.000Z`, line: `l${i}`, message: `m${i}` }));
	const payload = { version: 1, today: day, primaryHuman: { name: "human", aliases: [] }, knownPeople: [], agreements: situation.known ? [known] : [], entries: [{ conversation: "s1", rows }] };
	writeFileSync(input, JSON.stringify(payload, null, 1));
	writeFileSync(output, "");
	writeFileSync(persona, factsPersona);
	const job = factsJob({ input, output, persona, model });
	const result = await run(["--no-session", ...job.args], { env: { NUMARU_KIBITZER: "off", ...job.env }, cwd: dir, timeoutMs: 180_000 });
	check(result.code === 0, `the job ended with ${result.code}: ${result.stderr.slice(-400)}`);
	const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
	const recorded = [
		...lines(agreementsFile(output)).map((item) => ({ got: item.action === "new" ? `new ${item.applies}` : item.action, text: item.text })),
		// A rule of work is no fact, so none of these conversations holds one.
		...lines(output).map((item) => ({ got: "fact", text: item.text })),
	];
	return { got: recorded.map((item) => item.got).join(", ") || "nothing", texts: recorded.flatMap((item) => item.text ?? []) };
}

/** Every situation in both languages. Prints each and returns the names of those that went wrong. */
export async function measure(world, model, run) {
	const wrong = [];
	for (const [language, code] of languages.entries())
		for (const [i, situation] of situations.entries()) {
			const { got, texts } = await extract(join(world.root, "agreements", `${code}-${i}`), situation, language, model, run);
			const right = got === situation.want;
			if (!right) wrong.push(`${situation.name} (${code}): ${got} instead of ${situation.want}`);
			console.log(`${right ? "right" : "WRONG"}  ${code}  ${situation.name}: ${got}${texts.length ? ` - ${texts.join(" | ")}` : ""}`);
		}
	console.log(`${languages.length * situations.length - wrong.length} of ${languages.length * situations.length} right`);
	return wrong;
}

export default async function realAgreements(world) {
	await liveWorld(world);
	const [provider, ...id] = mainModel.split("/");
	const wrong = await measure(world, { provider, id: id.join("/") }, (args, options) => world.nmr(args, options));
	check(wrong.length === 0, wrong.join("\n"));
}
