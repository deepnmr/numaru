import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { browser } from "../../src/browser/index.ts";
import { createFake } from "../support/fake-api.ts";

export function browserExecutable(): string {
  const dir = process.env.NUMARU_BROWSER_DIR;
  if (!dir)
    throw new Error(
      "Set NUMARU_BROWSER_DIR to the downloaded Chromium browser directory.",
    );
  const find = (folder: string): string | undefined => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, item.name);
      if (item.isDirectory()) {
        const result = find(path);
        if (result) return result;
      } else if (
        ["chrome-headless-shell", "headless_shell"].includes(item.name)
      )
        return path;
    }
    return undefined;
  };
  const found = existsSync(dir) ? find(dir) : undefined;
  if (!found)
    throw new Error("Chromium headless shell missing from NUMARU_BROWSER_DIR.");
  return found;
}
export function fixture() {
  const fake = createFake(browser);
  fake.setSettings("browser", {
    engine: "playwright",
    executablePath: browserExecutable(),
  });
  return fake;
}
export const sample =
  '<title>Local test</title><form><label>Name<input id="name" aria-label="Name"></label><input type="password" value="PRIVATE_PASSWORD_MARKER"><button type="button" onclick="document.querySelector(\'output\').textContent=\'clicked\'">Change</button><button type="button" onclick="document.querySelector(\'output\').textContent=\'deleted\'">Delete</button></form><output>initial</output>';
export const url = `data:text/html,${encodeURIComponent(sample)}`;
export function data(result: { content: { text?: string | undefined }[] }) {
  return JSON.parse(
    result.content
      .filter((part) => part.text)
      .map((part) => part.text)
      .join(""),
  ) as {
    engine: string;
    pid?: number;
    profile?: string;
    path?: string;
    message?: string;
    elements: { ref: string; role: string; name: string; value?: string }[];
  };
}
