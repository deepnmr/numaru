import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { sources } from "../../src/screen/platform/macos.ts";

/** Compiles the shipped macOS helper with `main` in place of its own start file. */
export function compileHelper(home: string, main: string): string {
  const binary = join(home, "helper-check");
  const files = readdirSync(sources)
    .filter((f) => f.endsWith(".swift") && f !== "main.swift")
    .map((f) => join(sources, f));
  const start = readFileSync(join(sources, "main.swift"), "utf8");
  const validators = join(home, "Validators.swift");
  writePrivateFile(
    validators,
    "import Foundation\n" +
      start.slice(start.indexOf("func exact("), start.indexOf("func process(")),
  );
  execFileSync(
    "/usr/bin/swiftc",
    [...files, validators, join(import.meta.dirname, main), "-o", binary],
    { timeout: 100000 },
  );
  return binary;
}
