#!/usr/bin/env node
// The type check passes on the repository and fails on a file that is wrong on purpose (so a pass means something).
import { finish, run, withScratchProject } from "./lib/run.mjs";

const problems = [];
const real = run("bun", ["check", "--no-script"]);
if (real.code !== 0) problems.push(`type check failed:\n${real.output.slice(-1500)}`);
const control = withScratchProject("wrong.ts", 'import type { Api } from "./contract.ts";\nexport const n: number = "text";\nexport const f = (api: Api) => api.missing;\n', (dir) =>
	run("bun", ["check", "--no-script"], { cwd: dir }),
);
if (control.code === 0) problems.push("the control file with two type errors passed the type check");
if (!/TS2322/.test(control.output) || !/TS2339/.test(control.output)) problems.push(`the control run did not report both errors: ${control.output.slice(-300)}`);
finish("check-types", problems, real.output.trim().split("\n").at(-1));
