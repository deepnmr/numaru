// The browser of the picture tools: an empty profile, without the user's logins.
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { executable, libraryPath } from "../../../src/browser/resolve.ts";

export async function launch() {
	const root = process.env.NUMARU_HOME || join(homedir(), ".numaru");
	const library = await import(pathToFileURL(libraryPath(root)).href);
	const chromium = library.chromium ?? library.default.chromium;
	return chromium.launch({ executablePath: executable(root, process.env.NUMARU_BROWSER ?? ""), headless: true });
}
