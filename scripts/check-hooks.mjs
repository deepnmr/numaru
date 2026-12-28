#!/usr/bin/env node
// The repository's own commit hook is configured and runs the private-data scan, the type check and lint.
// The repository setting is read (--local): a tool that wraps git may add its own hook folder on top through the environment.
import { accessSync, constants, readFileSync } from "node:fs";
import { join } from "node:path";
import { finish, repoRoot, run } from "./lib/run.mjs";

const problems = [];
const hooksPath = run("git", ["config", "--local", "--get", "core.hooksPath"]).output.trim();
if (hooksPath !== "scripts/hooks") problems.push(`core.hooksPath is "${hooksPath}", expected "scripts/hooks"`);
const hook = join(repoRoot, "scripts", "hooks", "pre-commit");
try {
	accessSync(hook, constants.X_OK);
	const text = readFileSync(hook, "utf8");
	for (const needed of ["scripts/scan-private.mjs", "bun check --no-script", "bun lint --no-script", "set -e"]) {
		if (!text.includes(needed)) problems.push(`pre-commit does not run: ${needed}`);
	}
} catch {
	problems.push("scripts/hooks/pre-commit is missing or not executable");
}
finish("check-hooks", problems);
