import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { check, equal, exec, repoRoot } from "../lib.mjs";
import { untar } from "../../install/archive.mjs";

const sha = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

/** The folder npx would unpack: the install command beside one bundle that holds the given engine. */
async function npmPackage(world, version, engineArchive, engine) {
  const packed = await exec(
    process.execPath,
    ["scripts/pack.mjs", "--out", world.root, "--version", version, "--with-engine", engineArchive],
    { cwd: repoRoot, env: world.env(), timeoutMs: 120000 },
  );
  check(packed.code === 0, "pack: " + packed.stderr);
  const tarball = packed.stdout.trim();
  const dir = join(world.root, "npm-" + version);
  mkdirSync(dir);
  for (const [from, to] of [
    ["npm/numaru.mjs", "numaru.mjs"],
    ["scripts/install/install.mjs", "install.mjs"],
    ["scripts/install/release-keys.mjs", "release-keys.mjs"],
    ["scripts/install/archive.mjs", "archive.mjs"],
  ])
    copyFileSync(join(repoRoot, from), join(dir, to));
  copyFileSync(tarball, join(dir, basename(tarball)));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ type: "module", config: { engine } }),
  );
  return () =>
    exec(process.execPath, [join(dir, "numaru.mjs"), "--home", world.home, "--allow-unsigned"], {
      cwd: world.work,
      env: world.env(),
      timeoutMs: 240000,
    });
}

export default async function scenario(world) {
  const original = process.env.NUMARU_ENGINE_TGZ;
  check(original && existsSync(original), "set NUMARU_ENGINE_TGZ to the engine archive");
  const engine = JSON.parse(
    untar(readFileSync(original)).get("package/package.json").toString(),
  ).version;
  // The same engine number with other content: one more file in the archive.
  const other = join(world.root, "other", basename(original));
  mkdirSync(join(world.root, "other", "x"), { recursive: true });
  execFileSync("tar", ["-xzf", original, "-C", join(world.root, "other", "x")]);
  writeFileSync(join(world.root, "other", "x", "package", "CHANGED"), "changed\n");
  // In the form numaru reads; GNU's own form for long names is refused as any other special entry.
  execFileSync("tar", ["--format=ustar", "-czf", other, "-C", join(world.root, "other", "x"), "package"]);
  check(sha(other) !== sha(original), "the changed engine archive is identical");

  const root = join(world.home, ".numaru");
  const current = () => readFileSync(join(root, "current-version"), "utf8").trim();
  const record = join(root, "engine", "installed.json");
  const engineFiles = () =>
    execFileSync("find", [join(root, "engine", ".mitdol", "releases"), "-type", "f"], { encoding: "utf8", maxBuffer: 64 << 20 });

  const first = await (await npmPackage(world, "0.1.0", original, engine))();
  check(first.code === 0, "first install: " + first.stderr);
  equal(JSON.parse(readFileSync(record, "utf8"))[engine], sha(original), "recorded engine archive");
  const files = engineFiles();

  // What package.json says of the engine is not signed; the engine of the bundle counts.
  const same = await (await npmPackage(world, "0.1.1", original, "0.0.0"))();
  check(same.code === 0, "update with the same engine: " + same.stderr);
  equal(current(), "0.1.1", "version after the update with the same engine");

  const changed = await npmPackage(world, "0.1.2", other, engine);
  const refused = await changed();
  check(
    refused.code !== 0,
    "a package whose engine has the installed number but other content was accepted: " + refused.stdout,
  );
  check(!refused.stdout.includes("Installed:"), "the refused update reported an installation");
  check(
    refused.stderr.includes("mitdol " + engine) && refused.stderr.includes("different content"),
    "the refusal does not name the engine: " + refused.stderr,
  );
  equal(current(), "0.1.1", "version after the refused update");
  check(!existsSync(join(root, "releases", "0.1.2")), "the refused release was left on disk");
  equal(engineFiles(), files, "engine files after the refused update");

  // An installation made before the record existed cannot be compared: say so, keep its engine.
  rmSync(record);
  const unknown = await changed();
  check(unknown.code === 0, "update without a record: " + unknown.stderr);
  check(
    (unknown.stdout + unknown.stderr).includes("cannot be compared"),
    "a missing record was not reported: " + unknown.stdout + unknown.stderr,
  );
  equal(current(), "0.1.2", "version after the update without a record");
  equal(engineFiles(), files, "engine files after the update without a record");
}
