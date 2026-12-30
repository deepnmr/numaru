// What bin/nmr does in the shell, for Windows: bin/nmr.cmd starts this file with the arguments as Node.js parsed them.
// It lies in <root>/releases/<version>/admin/.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");
const entry = join(here, "entry.ts");
const args = process.argv.slice(2);
const admin = "doctor models upgrade rollback setup browser screen thread".split(" ");
const engineOnly = "--version -v --help -h update mcp auth install remove uninstall list config layers layer capabilities wake --list-models".split(" ");

/** As in bin/nmr: the exact age is checked by the admin command; a fresh stamp spares starting it. */
function syncIsDue() {
	const moved = process.env.MITDOL_CODING_AGENT_DIR;
	const agent = !moved ? join(root, "agent") : moved === "~" ? homedir() : /^~[\\/]/.test(moved) ? join(homedir(), moved.slice(2)) : moved;
	const gate = join(agent, ".models-sync-next");
	if (!existsSync(join(agent, "models.json")) || !existsSync(join(agent, ".models-sync.json")) || !existsSync(gate)) return true;
	const next = readFileSync(gate, "utf8").split("\n")[0].trim();
	if (!/^\d+$/.test(next) || Date.now() / 1000 >= Number(next)) return true;
	const settings = statSync(join(agent, "layer-data", "numaru", "settings.json"), { throwIfNoEntry: false });
	return settings !== undefined && settings.mtimeMs > statSync(gate).mtimeMs;
}

if (admin.includes(args[0])) await import("./entry.ts");
else {
	if (!engineOnly.includes(args[0]) && syncIsDue()) spawnSync(process.execPath, [entry, "models", "sync", "--auto"], { stdio: "inherit" });
	// cmd takes these as syntax; the engine's launcher passes its arguments on with %*, where cmd reads them once more.
	const meta = /([()\][%!^"`<>&|;, *?])/g;
	const word = (arg) => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`.replace(meta, "^$1").replace(meta, "^$1");
	const line = [join(root, "libexec", "nmr.cmd").replace(meta, "^$1"), ...args.map(word)].join(" ");
	const child = spawn(line, { stdio: "inherit", shell: true });
	// The engine decides what an interruption means; this process only waits for it.
	for (const signal of ["SIGINT", "SIGBREAK"]) process.on(signal, () => {});
	child.on("error", (error) => {
		console.error(`nmr: ${error.message}`);
		process.exit(1);
	});
	child.on("exit", (code) => process.exit(code ?? 1));
}
