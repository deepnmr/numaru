// Windows only, copied to <root>/libexec/: starts the launcher program of the release that current-version names.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const version = readFileSync(join(root, "current-version"), "utf8").trim();
if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) {
	console.error(`nmr: ${join(root, "current-version")} does not hold a version.`);
	process.exit(1);
}
await import(pathToFileURL(join(root, "releases", version, "admin", "nmr-windows.mjs")).href);
