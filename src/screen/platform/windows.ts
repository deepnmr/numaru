import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildLauncher } from "../backend.ts";

const script = fileURLToPath(
  new URL("../../../native/screen-helper/windows/helper.ps1", import.meta.url),
);
const expected =
  "dc47fbebde9cd533c2be04b229f8836e6895d9c906c752ba879bf652332777b6";
const system = String.raw`C:\Windows\System32`;
const bin = win32.join(system, "WindowsPowerShell", "v1.0");
const file = win32.join(bin, "powershell.exe");

export function verifyHelper(path: string) {
  if (
    !lstatSync(path).isFile() ||
    createHash("sha256")
      .update(readFileSync(path, "utf8").replaceAll("\r\n", "\n"))
      .digest("hex") !== expected
  )
    throw Error("Untrusted Windows screen helper");
}
export const launcher: BuildLauncher = async () => {
  verifyHelper(script);
  if (
    process.platform !== "win32" ||
    !lstatSync(file).isFile() ||
    realpathSync.native(file).toLowerCase() !== file.toLowerCase()
  )
    throw Error("Windows PowerShell 5.1 is required.");
  return {
    file,
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-File", script],
    cwd: dirname(script),
    env: {
      SystemRoot: "C:\\Windows",
      WINDIR: "C:\\Windows",
      PATH: [system, bin].join(";"),
      PSModulePath: win32.join(bin, "Modules"),
      TEMP: process.env.TEMP,
      TMP: process.env.TEMP,
      USERPROFILE: process.env.USERPROFILE,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      APPDATA: process.env.APPDATA,
    },
    startupFailure:
      "Windows PowerShell could not start the helper. Check execution policy, language mode, Add-Type and UI Automation availability.",
  };
};
