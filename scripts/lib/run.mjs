// Small process helpers shared by the check scripts.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function run(command, args, options = {}) {
	const result = spawnSync(command, args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
	return { code: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** Runs `fn(dir)` in a scratch project that has this repository's compiler settings and one extra source file. */
export function withScratchProject(fileName, source, fn) {
	const dir = mkdtempSync(join(tmpdir(), "numaru-check-"));
	try {
		cpSync(join(repoRoot, "tsconfig.json"), join(dir, "tsconfig.json"));
		cpSync(join(repoRoot, "package.json"), join(dir, "package.json"));
		if (existsSync(join(repoRoot, "node_modules"))) symlinkSync(join(repoRoot, "node_modules"), join(dir, "node_modules"));
		mkdirSync(join(dir, "src"), { recursive: true });
		cpSync(join(repoRoot, "src", "contract.ts"), join(dir, "src", "contract.ts"));
		writeFileSync(join(dir, "src", fileName), source);
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export function finish(name, problems, detail = "") {
	console.log(`${name}: ${problems.length === 0 ? "ok" : "FAILED"}${detail === "" ? "" : ` (${detail})`}`);
	for (const problem of problems) console.log(`  - ${problem}`);
	process.exit(problems.length === 0 ? 0 : 1);
}
