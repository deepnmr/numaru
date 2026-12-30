// Calls the engine's published release installer from its own unpacked distribution.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function installEngine(unpacked, tarball, home) {
  const folder = join(unpacked, "package");
  const metadata = JSON.parse(
    readFileSync(join(folder, "package.json"), "utf8"),
  );
  const command = Object.keys(metadata.bin)[0];
  if (typeof command !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(command))
    throw new Error("Invalid engine command name");
  const { installTarball } = await import(
    pathToFileURL(join(folder, "dist/layers/release/install.js")).href
  );
  await installTarball(tarball, home, {
    command,
    packageName: metadata.name,
    configDir: `.${command}`,
  });
  return join(home, `.${command}`, "bin", process.platform === "win32" ? `${command}.cmd` : command);
}
