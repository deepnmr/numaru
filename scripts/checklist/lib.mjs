// Runs checklist items and writes one evidence file per item. Used by run.mjs and tested by test/checklist/runner.test.ts.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Folder for evidence files. Outside the repository when NUMARU_EVIDENCE_DIR is set. */
export function evidenceDir() {
	return resolve(process.env.NUMARU_EVIDENCE_DIR ?? join(repoRoot, ".artifacts", "evidence"));
}

/** Runs a command and returns its exit code and combined output. Never throws for a failing command. */
export function runCommand(command, args, { cwd = repoRoot, env = process.env, timeoutMs = 900_000 } = {}) {
	return new Promise((resolveRun) => {
		const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		let output = "";
		const add = (chunk) => {
			output += chunk;
			if (output.length > 4_000_000) output = output.slice(-2_000_000);
		};
		child.stdout.on("data", add);
		child.stderr.on("data", add);
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		child.on("error", (error) => {
			clearTimeout(timer);
			resolveRun({ code: 127, output: `${output}\nspawn failed: ${error.message}` });
		});
		child.on("close", (code, signal) => {
			clearTimeout(timer);
			resolveRun({ code: code ?? (signal === null ? 1 : 137), output });
		});
	});
}

/** Reads the totals bun test prints. A count that is absent from the output is 0. */
export function parseBunTotals(output) {
	const count = (word) => {
		const match = new RegExp(`^\\s*(\\d+) ${word}\\b`, "m").exec(output);
		return match === null ? 0 : Number(match[1]);
	};
	return { pass: count("pass"), fail: count("fail"), skip: count("skip"), todo: count("todo") };
}

/** The command line a reader can paste to repeat one check. */
export function describeCheck(check) {
	if (check.kind === "unit") return `bun test --timeout 20000 ${check.files.map((file) => `./${file}`).join(" ")}`;
	if (check.kind === "e2e") return `node scripts/e2e/run.mjs ${check.name}`;
	if (check.kind === "live") return `node scripts/live/run.mjs ${check.name}`;
	return check.command;
}

/** Runs one check. A unit check passes only with at least one test, no failure and no skipped test. */
export async function runCheck(check, options = {}) {
	const run = options.runCommand ?? runCommand;
	const root = options.root ?? repoRoot;
	const command = describeCheck(check);
	if (check.kind === "unit") {
		const missing = check.files.filter((file) => !existsSync(join(root, file)));
		if (missing.length > 0) return { command, ok: false, code: 2, output: `missing test file: ${missing.join(", ")}` };
		const result = await run("bun", ["test", "--timeout", "20000", ...check.files.map((file) => `./${file}`)], { cwd: root });
		const totals = parseBunTotals(result.output);
		const reasons = [];
		if (result.code !== 0) reasons.push(`exit ${result.code}`);
		if (totals.pass === 0) reasons.push("no test ran");
		if (totals.fail > 0) reasons.push(`${totals.fail} failed`);
		if (totals.skip + totals.todo > 0) reasons.push(`${totals.skip + totals.todo} skipped`);
		return { command, ok: reasons.length === 0, code: result.code, output: `${result.output}\n[unit] ${JSON.stringify(totals)} ${reasons.join("; ")}` };
	}
	if (check.kind === "e2e" || check.kind === "live") {
		const script = join("scripts", check.kind, "run.mjs");
		if (!existsSync(join(root, script))) return { command, ok: false, code: 2, output: `missing ${script}` };
		const result = await run("node", [script, check.name], { cwd: root });
		return { command, ok: result.code === 0, code: result.code, output: result.output };
	}
	const result = await run("sh", ["-c", check.command], { cwd: root });
	if (check.kind === "cmd" && result.code === 77 && /^node scripts\/screen\/os-test\.mjs (mac|windows|x11|wayland) [a-z0-9-]+$/.test(command)) {
		const reason = /^NOT-VERIFIED:[ \t]*(\S.*)$/m.exec(result.output)?.[1];
		if (reason)
			return {
				command,
				ok: false,
				code: result.code,
				output: result.output,
				notVerified: reason,
			};
	}
	return {
		command,
		ok: result.code === 0,
		code: result.code,
		output: result.output,
	};
}

/** Runs every check of an item, writes `<dir>/<id>.txt`, and returns the verdict. */
export async function runItem(item, options = {}) {
	const dir = options.evidenceDir ?? evidenceDir();
	mkdirSync(dir, { recursive: true });
	const startedAt = new Date().toISOString();
	const results = [];
	for (const check of item.checks) results.push(await runCheck(check, options));
	const failed = results.length === 0 || results.some((result) => !result.ok && !result.notVerified);
	const state = failed ? "FAIL" : results.some((result) => result.notVerified) ? "NOT-VERIFIED" : "PASS";
	const lines = [`item: ${item.id}`, `criterion: ${item.pass}`, `started: ${startedAt}`, `finished: ${new Date().toISOString()}`, `verdict: ${state}`, ""];
	for (const result of results) {
		const status = result.notVerified ? `NOT-VERIFIED: ${result.notVerified}` : result.ok ? "ok" : "NOT ok";
		lines.push(`$ ${result.command}`, `exit: ${result.code} -> ${status}`, result.output.slice(-6000).trimEnd(), "");
	}
	const file = join(dir, `${item.id}.txt`);
	writeFileSync(file, `${lines.join("\n")}\n`);
	return {
		id: item.id,
		state,
		at: startedAt,
		file,
		checks: results.map(({ output, ...check }) => check),
	};
}

export function readState(dir = evidenceDir()) {
	const file = join(dir, "state.json");
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

export function writeState(state, dir = evidenceDir()) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "state.json"), `${JSON.stringify(state, null, "\t")}\n`);
}

/** Totals over all items; an item without a recorded verdict counts as undecided. */
export function summarize(items, state) {
	const totals = {
		total: items.length,
		pass: 0,
		fail: 0,
		notVerified: 0,
		undecided: 0,
	};
	for (const item of items) {
		const verdict = state[item.id]?.state;
		if (verdict === "PASS") totals.pass++;
		else if (verdict === "FAIL") totals.fail++;
		else if (verdict === "NOT-VERIFIED") totals.notVerified++;
		else totals.undecided++;
	}
	return totals;
}

/** The text of docs/CHECKLIST.md. */
export function renderDoc(items, areas, state) {
	const totals = summarize(items, state);
	const out = [
		"# 체크리스트 (CHECKLIST)",
		"",
		"이 문서는 `scripts/checklist/items.mjs` 에서 만든다(`node scripts/checklist/run.mjs --write-doc`). 손으로 고치지 않는다.",
		"",
		"- 항목 하나를 다시 확인: `node scripts/checklist/run.mjs <번호>` (전체: `--all`)",
		"- 증거: `$NUMARU_EVIDENCE_DIR/<번호>.txt` (정하지 않으면 `.artifacts/evidence/`). 실행한 명령, 끝남 값, 출력 끝부분이 들어 있다.",
		"- 실제 엔진 시험(e2e)과 실제 모델 시험(live)은 `NUMARU_ENGINE_BIN` 에 엔진 실행 파일 경로가 있어야 한다.",
		"- 그 밖에 필요한 환경 변수: `NUMARU_ENGINE_SRC`(엔진 소스, S7), `NUMARU_ENGINE_TGZ`(엔진 묶음, 설치 시험), `NUMARU_BROWSER_DIR`(시험용 브라우저를 내려받은 폴더, 브라우저 단위·실제 엔진 시험), `NUMARU_LIVE_OPENCODEX_HOME`(실제 모델 시험), `NUMARU_OVERLAP_REFS`(겹침 검사 대조 폴더), 화면 조작의 원격 시험은 `NUMARU_SCREEN_*`. 빠지면 그 검사는 이유를 말하며 실패한다(건너뛰지 않는다).",
		"- 통과는 그 항목의 모든 확인 명령이 0 으로 끝난 것이다. 단위 시험은 시험이 1개 이상 돌고 실패 0, 건너뜀 0 이어야 한다.",
		"",
		`합계: PASS ${totals.pass} / 전체 ${totals.total}, FAIL ${totals.fail}, 미판정 ${totals.undecided}, NOT-VERIFIED ${totals.notVerified}`,
		"",
	];
	for (const [area, title] of Object.entries(areas)) {
		const rows = items.filter((item) => item.area === area);
		if (rows.length === 0) continue;
		out.push(`## ${area}. ${title}`, "", "| 번호 | 통과 기준 | 확인 명령 | 상태 |", "|---|---|---|---|");
		for (const item of rows) {
			const commands = item.checks.map((check) => `\`${describeCheck(check).replaceAll("|", "\\|")}\``).join("<br>");
			out.push(`| ${item.id} | ${item.pass.replaceAll("|", "\\|")} | ${commands} | ${state[item.id]?.state ?? "미판정"} |`);
		}
		out.push("");
	}
	return out.join("\n");
}
