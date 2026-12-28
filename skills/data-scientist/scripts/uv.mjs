#!/usr/bin/env node
// node uv.mjs   whether uv can be run, from where, and the commands that would install or upgrade it on this
// platform. It changes nothing: installing uv writes to the user's home, so a person decides that.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { arch, homedir, platform } from "node:os";
import { delimiter, join } from "node:path";

const windows = platform() === "win32";
const local = join(homedir(), ".local", "bin");
const version = (command) => {
	const done = spawnSync(command, ["--version"], { encoding: "utf8" });
	return done.status === 0 ? done.stdout.trim() : undefined;
};
const onPath = (process.env.PATH ?? "").split(delimiter).find((folder) => existsSync(join(folder, windows ? "uv.exe" : "uv")));
const inLocal = existsSync(join(local, windows ? "uv.exe" : "uv"));
const current = version("uv") ?? (inLocal ? version(join(local, "uv")) : undefined);
const has = (command) => version(command) !== undefined;

const install = windows
	? ['powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"', "winget install --id=astral-sh.uv -e"]
	: [has("curl") ? "curl -LsSf https://astral.sh/uv/install.sh | sh" : "wget -qO- https://astral.sh/uv/install.sh | sh", ...(has("brew") ? ["brew install uv"] : [])];
const upgrade = onPath?.includes("homebrew") || onPath?.includes("Cellar") ? "brew upgrade uv" : onPath?.toLowerCase().includes("winget") ? "winget upgrade astral-sh.uv" : "uv self update";

console.log(
	JSON.stringify(
		{
			platform: `${platform()}-${arch()}`,
			found: current !== undefined,
			version: current ?? null,
			path: onPath ?? (inLocal ? local : null),
			onPath: onPath !== undefined,
			pathHint: !onPath && inLocal ? (windows ? `$env:Path = "${local};$env:Path"` : `export PATH="${local}:$PATH"`) : null,
			install: current === undefined ? install : [],
			upgrade: current === undefined ? null : upgrade,
			gitBash: /^(MINGW|MSYS|CYGWIN)/i.test(process.env.MSYSTEM ?? "") ? "use the Linux installer inside WSL, or the PowerShell command" : null,
		},
		null,
		1,
	),
);
