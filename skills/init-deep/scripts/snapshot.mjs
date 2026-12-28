#!/usr/bin/env node
// Records what the AGENTS.md files describe, so that numaru can tell later when they are out of date.
//   node snapshot.mjs [--mode local|committed]
// local: the files stay out of git on this computer. committed: they belong to the repository. Without a mode the
// present state decides: committed when the AGENTS.md at the top is tracked.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const sources = new Set(".ts .tsx .js .jsx .py .go .rs .java .kt .swift .rb .php .c .cpp .cs .scala .lua .ex .exs .zig .dart".split(" "));
const [first, last] = ["# >>> numaru init-deep (managed)", "# <<< numaru init-deep (managed)"];
const block = [first, "# Written by the init-deep skill; run it again to change the mode.", "/.numaru/init-deep.json", "AGENTS.md", last].join("\n");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

try {
	const { values } = parseArgs({ options: { mode: { type: "string" } } });
	if (values.mode !== undefined && values.mode !== "local" && values.mode !== "committed") throw new Error("--mode is local or committed");
	const root = git(process.cwd(), "rev-parse", "--show-toplevel").trim();
	const commitSha = git(root, "rev-parse", "HEAD").trim();
	const files = git(root, "ls-files", "-z").split("\0").filter(Boolean);
	const tracked = files.includes("AGENTS.md");
	const mode = values.mode ?? (tracked ? "committed" : "local");
	let loc = 0;
	for (const file of files) {
		const path = join(root, file);
		if (sources.has(extname(file)) && existsSync(path) && lstatSync(path).isFile()) for (const byte of readFileSync(path)) if (byte === 10) loc++;
	}

	const exclude = resolve(root, git(root, "rev-parse", "--git-path", "info/exclude").trim());
	const before = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
	const start = before.indexOf(first);
	const end = before.indexOf(last, start);
	if (start >= 0 && end < 0) throw new Error(`${exclude} has the line "${first}" without its end; repair it by hand`);
	const others = start < 0 ? before : before.slice(0, start) + before.slice(end + last.length).replace(/^\n/, "");
	const after = mode === "local" ? `${others}${others === "" || others.endsWith("\n") ? "" : "\n"}${block}\n` : others;
	if (after !== before) {
		mkdirSync(dirname(exclude), { recursive: true });
		writeFileSync(exclude, after);
	}

	const record = { commitSha, fileCount: files.length, loc, timestamp: Date.now(), mode };
	mkdirSync(join(root, ".numaru"), { recursive: true });
	writeFileSync(join(root, ".numaru", "init-deep.json"), `${JSON.stringify(record)}\n`);
	console.log(JSON.stringify({ ...record, ...(mode === "local" && tracked ? { note: "AGENTS.md is tracked, so git still shows its changes" } : {}) }, null, 1));
} catch (error) {
	console.error(`snapshot: ${error.stderr || error.message}`);
	process.exitCode = 1;
}
