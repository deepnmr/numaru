#!/usr/bin/env node
// Lint passes on the repository without warnings and fails on a file that is wrong on purpose.
import { finish, run, withScratchProject } from "./lib/run.mjs";

const problems = [];
const real = run("bun", ["lint", "--no-script"]);
if (real.code !== 0) problems.push(`lint failed:\n${real.output.slice(-1500)}`);
if (/\b[1-9]\d* (?:problems?|warnings?)\b/.test(real.output)) problems.push(`lint reported problems:\n${real.output.slice(-800)}`);
const control = withScratchProject("wrong.ts", "export function f() {\n\tdebugger;\n\treturn 1;\n}\n", (dir) => run("bun", ["lint", "--no-script"], { cwd: dir }));
if (control.code === 0) problems.push("the control file with a debugger statement passed lint");
finish("check-lint", problems, real.output.trim().split("\n").at(-1));
