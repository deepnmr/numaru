#!/usr/bin/env node
// The engine checkout named by NUMARU_ENGINE_SRC is at the pinned commit and has no change to tracked files.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { finish, repoRoot, run } from "./lib/run.mjs";

const pin = readFileSync(join(repoRoot, "engine.pin"), "utf8").trim();
const source = process.env.NUMARU_ENGINE_SRC ?? "";
const problems = [];
if (source === "" || !existsSync(join(source, ".git"))) {
	finish("check-engine-untouched", ["NUMARU_ENGINE_SRC must be the path of the engine git checkout"]);
}
const git = (...args) => run("git", ["-C", source, ...args]);
const head = git("rev-parse", "HEAD").output.trim();
if (head !== pin) problems.push(`engine HEAD is ${head}, pinned ${pin}`);
const status = git("status", "--porcelain").output.trim();
if (status !== "") problems.push(`engine has changes:\n${status.slice(0, 800)}`);
const diff = git("diff", "--stat", "HEAD").output.trim();
if (diff !== "") problems.push(`engine diff is not empty:\n${diff.slice(0, 800)}`);
finish("check-engine-untouched", problems, `HEAD ${head.slice(0, 10)}, changed lines 0`);
