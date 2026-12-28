#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { verifyBundle } from "./install/archive.mjs";

const temporary = mkdtempSync(join(tmpdir(), "numaru-pack-check-"));
try {
  const archive = execFileSync(
    process.execPath,
    ["scripts/pack.mjs", "--out", temporary],
    { encoding: "utf8" },
  ).trim();
  const { files } = verifyBundle(readFileSync(archive));
  // Tools of a skill and of the material it reads belong to the product; the repository's own scripts do not.
  const shippedScripts = /^layer\/(skills\/[^/]+|third-party\/[^/]+\/[^/]+)\/scripts\//;
  for (const name of files.keys())
    if (
      name
        .replace(shippedScripts, "layer/")
        .split("/")
        .some(
          (part) =>
            part.startsWith(".") ||
            ["test", "tests", "scripts", "node_modules", "evidence"].includes(
              part,
            ),
        )
    )
      throw new Error(`Forbidden packed path: ${name}`);
  for (let index = 2; index < process.argv.length; index++)
    if (process.argv[index] === "--has") {
      const name = process.argv[++index];
      if (!files.has(name) && !files.has(`layer/${name}`))
        throw new Error(`Bundle missing ${name}`);
    }
  const tree = join(temporary, "tree");
  mkdirSync(tree);
  for (const [name, data] of files) {
    const path = join(tree, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
  execFileSync("git", ["init", "-q", tree]);
  execFileSync(
    process.execPath,
    [join(process.cwd(), "scripts/scan-private.mjs")],
    { cwd: tree, stdio: "inherit" },
  );
  console.log(
    `PASS bundle: ${files.size} files, hashes, layout, and private scan`,
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
