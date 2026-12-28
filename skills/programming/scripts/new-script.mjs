#!/usr/bin/env node
// Writes a single-file Python script with PEP 723 inline metadata, ready for `uv run`.
//   node new-script.mjs <name> [--output|-o <file>] [--deps|-d <requirement>]... [--py 3.13]
// Without --output the file goes to <os temp folder>/uv-scripts/<name>.py. On anything but Windows the
// file is made executable, so `./<name>.py` works through the uv shebang.
import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const usage = "usage: new-script.mjs <name> [--output|-o <file>] [--deps|-d <requirement>]... [--py <version>]";

function parse(argv) {
	const found = { name: undefined, output: undefined, deps: [], py: "3.13" };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "-h" || arg === "--help") {
			console.log(usage);
			process.exit(0);
		}
		if (["--output", "-o", "--deps", "-d", "--py"].includes(arg)) {
			const value = argv[++index];
			if (value === undefined) quit(`${arg} needs a value`);
			if (arg === "--deps" || arg === "-d") found.deps.push(value);
			else if (arg === "--py") found.py = value;
			else found.output = value;
		} else if (arg.startsWith("-")) quit(`unknown option ${arg}`);
		else if (found.name === undefined) found.name = arg;
		else quit(`unexpected argument ${arg}`);
	}
	if (found.name === undefined) quit("a script name is required");
	return found;
}

function quit(message) {
	console.error(`${message}\n${usage}`);
	process.exit(2);
}

function render(file, deps, py) {
	const listed = deps.length > 0 ? deps.map((dep) => `#     "${dep}",`) : ['#     # list requirements here, for example "httpx2[http2,brotli,zstd]"'];
	return [
		"#!/usr/bin/env -S uv run --script",
		"# /// script",
		`# requires-python = ">=${py}"`,
		"# dependencies = [",
		...listed,
		"# ]",
		"# ///",
		"",
		"# ─── How to run ───",
		"# uv runs this file in a throwaway environment built from the block above,",
		"# so no virtualenv and no pip install are needed.",
		"#   uv run " + file,
		"#   chmod +x " + file + " && ./" + file + "    # or straight through the shebang",
		"# Without uv, install it first: curl -LsSf https://astral.sh/uv/install.sh | sh",
		"# ──────────────────",
		"",
		"from __future__ import annotations",
		"",
		"",
		"def main() -> None:",
		'    """TODO: implement."""',
		"",
		"",
		'if __name__ == "__main__":',
		"    main()",
		"",
	].join("\n");
}

const { name, output, deps, py } = parse(process.argv.slice(2));
const file = name.endsWith(".py") ? name : `${name}.py`;
const target = output ?? join(tmpdir(), "uv-scripts", file);
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, render(file, deps, py));
if (process.platform !== "win32") chmodSync(target, statSync(target).mode | 0o111);
console.log(`✓ Created: ${target}`);
console.log(`  Run: uv run ${target}`);
