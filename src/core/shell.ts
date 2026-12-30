// The shell that runs a command line the model wrote: /bin/sh, or Git Bash on Windows.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, win32 } from "node:path";

export interface ShellInvocation {
  file: string;
  args: string[];
  /** Variables to add to the child's environment. */
  env: Record<string, string>;
}

const commandVariable = "NUMARU_SHELL_COMMAND";
// Bash for Windows cuts a long quoted argument and splits one at line breaks, so the command travels in a
// variable, as the engine's bash tool does it. The variable is dropped before the command runs.
const runner = `eval -- "unset ${commandVariable}; $${commandVariable}"`;

const missing = "No bash found. Install Git for Windows (https://git-scm.com/download/win) so that git is on PATH.";
let bash: string | null | undefined;
/**
 * Git Bash: `<root>\\bin\\bash.exe` of the Git whose git.exe is on PATH, else of the usual installation folders.
 * git.exe is taken from the folders of PATH only: Windows would look for a bare name in the working folder first.
 */
function gitBash(): string {
  if (bash === null) throw new Error(missing);
  if (bash !== undefined) return bash;
  const candidates: string[] = [];
  const git = (process.env.PATH ?? "")
    .split(win32.delimiter)
    .filter((folder) => isAbsolute(folder))
    .map((folder) => win32.join(folder, "git.exe"))
    .find((path) => existsSync(path));
  const reported = git ? spawnSync(git, ["var", "GIT_SHELL_PATH"], { encoding: "utf8", timeout: 5000, windowsHide: true }) : undefined;
  const suffix = win32.join("usr", "bin", "sh.exe");
  const shell = reported?.status === 0 ? win32.normalize(reported.stdout.trim()) : "";
  if (shell.toLowerCase().endsWith(`\\${suffix}`)) candidates.push(win32.join(shell.slice(0, -suffix.length), "bin", "bash.exe"));
  for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && win32.join(process.env.LOCALAPPDATA, "Programs")])
    if (root) candidates.push(win32.join(root, "Git", "bin", "bash.exe"));
  bash = candidates.find((path) => existsSync(path)) ?? null;
  if (bash === null) throw new Error(missing);
  return bash;
}

/** The shell with the command as an argument, for a starter that cannot add a variable. Bash for Windows may cut a very long one. Throws on Windows without Git for Windows. */
export function shellArgv(command: string): { file: string; args: string[] } {
  return process.platform === "win32" ? { file: gitBash(), args: ["-c", command] } : { file: "sh", args: ["-c", command] };
}

/** How to start `command` in a shell. Throws on Windows when Git for Windows is not installed. */
export function shellInvocation(command: string): ShellInvocation {
  if (process.platform !== "win32") return { file: "/bin/sh", args: ["-c", command], env: {} };
  return { file: gitBash(), args: ["-c", runner], env: { [commandVariable]: command } };
}
