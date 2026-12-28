import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { ensurePrivateDir } from "../core/private-files.ts";
import {
  egoCommand,
  executable,
  libraryPath,
  playwrightVersion,
} from "./resolve.ts";

const run = (command: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)),
    );
  });
export async function main(
  args: string[],
  root = join(homedir(), ".numaru"),
): Promise<void> {
  if (args[0] === "install") {
    const folder = ensurePrivateDir(join(root, "browser"));
    const browsers = ensurePrivateDir(join(folder, "browsers"));
    console.log(
      `Installing playwright-core@${playwrightVersion} in numaru's browser folder.`,
    );
    await run(
      "npm",
      ["install", "--prefix", folder, `playwright-core@${playwrightVersion}`],
      process.env,
    );
    const require = createRequire(join(folder, "package.json"));
    const cli = join(
      dirname(require.resolve("playwright-core/package.json")),
      "cli.js",
    );
    await run(process.execPath, [cli, "install", "chromium", "--only-shell"], {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: browsers,
    });
  } else if (args[0] === "status") {
    let library = false;
    let browser = false;
    try {
      libraryPath(root);
      library = true;
    } catch {
      /* missing installation is status data */
    }
    try {
      executable(root, "");
      browser = true;
    } catch {
      /* missing executable is status data */
    }
    console.log(
      JSON.stringify({
        auto: egoCommand() ? "ego" : "playwright",
        ego: Boolean(egoCommand()),
        playwright: { library, browser },
        version: playwrightVersion,
      }),
    );
  } else throw new Error("Usage: nmr browser install | status");
}
