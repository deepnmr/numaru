import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  statSync,
} from "node:fs";
import { delimiter, join, isAbsolute } from "node:path";
import { createRequire } from "node:module";

export const playwrightVersion = "1.66.1";
export function egoCommand(): string | undefined {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const file = join(
      folder,
      process.platform === "win32" ? "ego-browser.exe" : "ego-browser",
    );
    try {
      accessSync(file, constants.X_OK);
      if (!statSync(file).isFile()) continue;
      return file;
    } catch {
      /* next PATH entry */
    }
  }
  return undefined;
}
export function libraryPath(root: string): string {
  for (const base of [join(root, "browser", "package.json"), import.meta.url]) {
    try {
      return createRequire(base).resolve("playwright-core");
    } catch {
      /* next installation */
    }
  }
  throw new Error("Browser library missing. Run nmr browser install.");
}
export function executable(root: string, configured: string): string {
  if (configured) {
    if (existsSync(configured)) return configured;
    throw new Error("Browser executable missing. Run nmr browser install.");
  }
  const folder = join(root, "browser", "browsers");
  const search = (dir: string): string | undefined => {
    if (!existsSync(dir)) return undefined;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        const found = search(path);
        if (found) return found;
      } else if (
        [
          "chrome-headless-shell",
          "headless_shell",
          "chrome",
          "Chromium",
        ].includes(entry.name)
      )
        return path;
    }
    return undefined;
  };
  const downloaded = search(folder);
  if (downloaded) return downloaded;
  for (const file of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ]) {
    if (existsSync(file)) return file;
  }
  throw new Error("Browser executable missing. Run nmr browser install.");
}
