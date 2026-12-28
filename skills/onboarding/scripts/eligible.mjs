#!/usr/bin/env node
// Whether the first session may offer to write AGENTS.md files, by the same measure as numaru's init-deep advisor:
// a git repository, folders with enough source, and at least half of them without an AGENTS.md at or above them.
// It also tells whether the user switched the advisor off. Prints one JSON object; it only reads.
//   node eligible.mjs [--cwd <folder>] [--config-root <folder, default ~/.numaru>]
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const usage = "usage: eligible.mjs [--cwd <folder>] [--config-root <folder>]";

function options(argv) {
	const found = { cwd: process.cwd(), configRoot: join(homedir(), ".numaru") };
	for (let index = 0; index < argv.length; index += 2) {
		const flag = { "--cwd": "cwd", "--config-root": "configRoot" }[argv[index]];
		if (!flag || argv[index + 1] === undefined) throw new Error(usage);
		found[flag] = resolve(argv[index + 1]);
	}
	return found;
}
const switchedOff = (folder, name) => {
	try {
		return JSON.parse(readFileSync(join(folder, `${name}.json`), "utf8"))?.off === true;
	} catch {
		return false;
	}
};

export async function main(argv) {
	const opts = options(argv);
	const warn = process.emitWarning;
	// Loading TypeScript may announce itself on stderr; the JSON on stdout is the answer.
	process.emitWarning = () => undefined;
	let measure;
	try {
		measure = await import("../../../src/initdeep/measure.ts");
	} finally {
		process.emitWarning = warn;
	}
	const { coverage, git, limits, repository } = measure;
	const root = (await git(opts.cwd, "rev-parse", "--show-toplevel"))?.trim();
	if (!root) return { eligible: false, gate: "repository", root: null };
	const repo = await repository(root);
	const advisor = join(opts.configRoot, "init-deep-advisor");
	const advisorOff = switchedOff(advisor, "everywhere") || (repo !== undefined && switchedOff(advisor, repo.id));
	const { candidates, covered } = await coverage(root);
	const missingRatio = candidates === 0 ? 0 : 1 - covered / candidates;
	const result = { root, candidates, covered, missingRatio: Math.round(missingRatio * 100) / 100, limits: { missingRatio: limits.missingRatio, folderFiles: limits.folderFiles, folderLines: limits.folderLines, folderDepth: limits.folderDepth }, advisorOff };
	if (candidates === 0) return { eligible: false, gate: "candidates", ...result };
	if (missingRatio < limits.missingRatio) return { eligible: false, gate: "coverage", ...result };
	if (advisorOff) return { eligible: false, gate: "advisor-off", ...result };
	return { eligible: true, gate: null, ...result };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).then(
		(result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`),
		(error) => {
			process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
			process.exit(2);
		},
	);
}
