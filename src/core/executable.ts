import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";

/** Path of a program. Programs that belong to the project count only when its folder is trusted. */
export function executable(
  command: string,
  root: string,
  trusted = false,
  localFirst = false,
): string | undefined {
  const local = [join(root, "node_modules", ".bin", command)];
  for (const path of command.includes("/")
    ? isAbsolute(command)
      ? [command]
      : trusted
        ? [resolve(root, command)]
        : []
    : [
        ...(trusted && localFirst ? local : []),
        ...(process.env.PATH ?? "")
          .split(delimiter)
          .filter((dir) => isAbsolute(dir))
          .map((dir) => join(dir, command)),
        ...(trusted && !localFirst ? local : []),
      ]) {
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      /* Try the next search directory. */
    }
  }
  return undefined;
}
