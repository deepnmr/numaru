import { execFile } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensurePrivateDir } from "../../core/private-files.ts";
import type { CheckCommand, Launcher } from "../backend.ts";

export const sources = fileURLToPath(
  new URL("../../../native/screen-helper/linux/", import.meta.url),
);
export const interpreter = "/usr/bin/python3";
// What the helper needs to find the display, the session bus and the seat. Nothing else of
// the caller's environment reaches it: no module paths, no preloads, no toolkit switches.
const passed = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "XDG_SESSION_TYPE",
  "DBUS_SESSION_BUS_ADDRESS",
  "HOME",
  "LANG",
  "SSH_CONNECTION",
  "SSH_CLIENT",
  "SSH_TTY",
];

/** The helper is plain source: refuse files or folders another user could have changed. */
function trusted(path: string, folder = false) {
  const st = lstatSync(path);
  if (
    (folder ? !st.isDirectory() : !st.isFile()) ||
    ![0, process.getuid?.()].includes(st.uid) ||
    (st.mode & 0o022) !== 0
  )
    throw Error("Untrusted screen helper");
}

function environment(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin" };
  for (const name of passed) if (from[name]) env[name] = from[name];
  return env;
}

export function command(dir = sources) {
  return { file: interpreter, args: ["-I", "-B", join(dir, "main.py")] };
}

export async function launcher(
  root: string,
  _check: CheckCommand,
  dir = sources,
  python = interpreter,
): Promise<Launcher> {
  let files: string[];
  try {
    // The interpreter path is usually a link (python3 -> python3.12): check what it names.
    trusted(realpathSync(python));
    trusted(dir, true);
    files = readdirSync(dir).filter((name) => name.endsWith(".py"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw Error(
        "Screen control on Linux needs /usr/bin/python3 and the helper sources of this installation. Nothing is installed for you.",
        { cause: error },
      );
    throw error;
  }
  if (!files.includes("main.py")) throw Error("Invalid bundled helper");
  for (const name of files) trusted(join(dir, name));
  const cwd = ensurePrivateDir(join(root, "screen"));
  return {
    file: python,
    args: command(dir).args,
    cwd,
    env: environment(process.env),
  };
}

export interface PrepareReport {
  session: string;
  prepared: boolean;
  portalRequests: number;
  message: string;
}
export type RunHelper = (
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
) => Promise<string>;

const runHelper: RunHelper = (file, args, env) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { env, timeout: 10000 }, (error, stdout) => {
      // Exit status 3 means "not prepared"; the report on standard output says why.
      if (error && typeof stdout !== "string") reject(error);
      else resolve(stdout);
    });
  });

/**
 * The user-typed `nmr screen prepare`. It asks the helper what this session allows.
 * On Wayland no portal session can be kept for later calls without the risk of a consent
 * window opening during a model call, so the step explains the limits and fails.
 */
export async function prepare(
  root: string,
  run: RunHelper = runHelper,
  print: (line: string) => void = console.log,
  dir = sources,
  python = interpreter,
): Promise<void> {
  const launch = await launcher(root, async () => {}, dir, python);
  let report: PrepareReport;
  try {
    report = JSON.parse(
      await run(launch.file, [...launch.args, "--prepare"], launch.env),
    ) as PrepareReport;
  } catch {
    throw Error(
      "The screen helper did not answer. Check that /usr/bin/python3 works.",
    );
  }
  if (
    typeof report?.message !== "string" ||
    typeof report.prepared !== "boolean" ||
    report.portalRequests !== 0
  )
    throw Error("The screen helper gave an invalid answer.");
  if (!report.prepared) throw Error("Not prepared. " + report.message);
  print(report.message);
}
