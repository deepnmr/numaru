#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  lstatSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { hash, signedText, signerOf, tar } from "./install/archive.mjs";
import { docs } from "./pack-docs.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: {
    out: { type: "string", default: "." },
    version: { type: "string" },
    "with-engine": { type: "string" },
  },
});
const layer = JSON.parse(readFileSync(join(root, "layer.json"), "utf8"));
const version = values.version ?? layer.version;
if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))
  throw new Error("Invalid version");
const files = new Map();
function collect(source, target) {
  if (!existsSync(source)) return;
  const stat = lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error(`Cannot pack link: ${target}`);
  if (stat.isDirectory()) {
    for (const name of readdirSync(source).sort())
      if (!name.startsWith(".") && name !== "node_modules")
        collect(join(source, name), `${target}/${name}`);
  } else files.set(target, readFileSync(source));
}
for (const name of ["src", "agents", "skills", "third-party", "native"])
  collect(join(root, name), `layer/${name}`);
if (process.platform === "darwin") {
  const { homedir } = await import("node:os");
  const helper = "screen-macos-" + process.arch;
  const source = join(homedir(), ".numaru", "screen", helper);
  if (existsSync(source)) {
    const target = "layer/native/screen-helper/macos/" + helper;
    collect(source, target);
    collect(source + ".sha256", target + ".sha256");
    collect(source + ".source", target + ".source");
    const { sourceHash } = await import("../src/screen/platform/macos.ts");
    if (
      files
        .get(target + ".source")
        ?.toString()
        .trim() !== sourceHash()
    )
      throw Error(
        "Screen helper does not match current Swift sources. Rebuild it before packaging.",
      );
    if (
      files
        .get(target + ".sha256")
        ?.toString()
        .trim() !== hash(files.get(target))
    )
      throw Error("Invalid screen helper checksum");
  }
}
for (const name of ["LICENSE", "NOTICE", ...docs]) {
  if (!existsSync(join(root, name))) throw new Error(`Missing ${name}`);
  collect(join(root, name), name);
}
files.set(
  "layer/layer.json",
  Buffer.from(
    JSON.stringify({ ...layer, version, main: "src/index.ts" }, null, 2) + "\n",
  ),
);
files.set(
  "admin/entry.ts",
  Buffer.from(
    'import { main } from "../layer/src/admin/cli.ts";\nawait main(process.argv.slice(2));\n',
  ),
);
collect(join(root, "bin/nmr"), "admin/nmr");
collect(join(root, "bin/nmr.cmd"), "admin/nmr.cmd");
collect(join(root, "bin/nmr-windows.mjs"), "admin/nmr-windows.mjs");
collect(join(root, "bin/nmr-start.mjs"), "admin/nmr-start.mjs");
for (const name of ["install.mjs", "archive.mjs", "release-keys.mjs"])
  collect(join(root, "scripts/install", name), `admin/${name}`);
if (values["with-engine"]) {
  // collect() passes over what is not there; a bundle that should bring an engine must not go without it.
  if (!existsSync(resolve(values["with-engine"])))
    throw new Error(`No engine archive at ${resolve(values["with-engine"])}`);
  collect(
    resolve(values["with-engine"]),
    `engine/${values["with-engine"].split("/").at(-1)}`,
  );
  collect(join(root, "scripts/install/engine.mjs"), "engine/install.mjs");
}
const manifest = {
  version,
  engine: layer.engine,
  files: Object.fromEntries(
    [...files].map(([name, data]) => [
      name,
      { sha256: hash(data), size: data.length },
    ]),
  ),
};
// NUMARU_SIGN_WITH names a program that gets the text on its input and answers {"key": name, "value": base64}. The private
// key stays with that program; without one the bundle is not signed, and installing it needs --allow-unsigned.
if (process.env.NUMARU_SIGN_WITH) {
  manifest.signature = JSON.parse(
    execFileSync(process.env.NUMARU_SIGN_WITH, { input: signedText(manifest), encoding: "utf8" }),
  );
  signerOf(manifest);
}
files.set(
  "MANIFEST.json",
  Buffer.from(JSON.stringify(manifest, null, 2) + "\n"),
);
mkdirSync(resolve(values.out), { recursive: true });
const output = join(resolve(values.out), `numaru-${version}.tgz`);
writeFileSync(
  output,
  tar([...files].map(([name, data]) => [`numaru-${version}/${name}`, data])),
);
console.log(output);
