// Launchers are batch files on Windows and shell scripts elsewhere; this starts one and returns what it printed.
import { execFileSync } from "node:child_process";

const windows = process.platform === "win32";

/** The file name of a launcher for `command`. */
export const launcherName = (command: string): string => (windows ? `${command}.cmd` : command);

// cmd takes these as syntax, also inside the arguments of a batch file it starts.
const meta = /([()\][%!^"`<>&|;, *?])/g;

/**
 * Node.js does not start a batch file without a shell, so on Windows the command line for cmd is written here.
 * The escapes are doubled because a launcher passes its arguments on with %*, where cmd reads them once more.
 */
export function runLauncher(path: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  if (!windows) return execFileSync(path, args, { encoding: "utf8", env });
  const word = (arg: string) =>
    `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`.replace(meta, "^$1").replace(meta, "^$1");
  const line = [path.replace(meta, "^$1"), ...args.map(word)].join(" ");
  return execFileSync(line, { encoding: "utf8", env, shell: true });
}
