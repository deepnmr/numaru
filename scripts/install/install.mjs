#!/usr/bin/env node
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, relative, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { newer, requireSigned, untar, verifyBundle } from "./archive.mjs";

export { newer };

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
// Resolve HOME aliases (such as macOS /var), but never follow a linked install root.
function installRootAt(home, name) {
  const root = join(realpathSync(home), name);
  if (lstatSync(root, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error("launcher folder cannot contain symbolic links");
  return root;
}
function directory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}
function put(path, data, executable = false) {
  directory(dirname(path));
  writeFileSync(path, data, { mode: 0o600 });
  chmodSync(path, executable ? 0o700 : 0o600);
}

/** A bundle given by its path is read once, so that what is checked is what is installed, also from a pipe. */
const bytesOf = (tarball) => (typeof tarball === "string" ? readFileSync(tarball) : tarball);

const manifestBytes = (bundle) => Buffer.from(JSON.stringify(bundle.manifest, null, 2) + "\n");

// Compare with verified incoming bytes, never checksums supplied by the installed release.
function checkRelease(root, release, bundle) {
  const expected = new Map(bundle.files);
  expected.set("MANIFEST.json", manifestBytes(bundle));
  const mismatch = () => {
    throw new Error(`Installed numaru ${bundle.version} does not match this bundle. Nothing was activated.`);
  };
  for (const dir of [root, dirname(release), release])
    if (!lstatSync(dir).isDirectory()) mismatch();
  function visit(dir) {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        visit(path);
        continue;
      }
      const file = relative(release, path);
      const bytes = expected.get(file);
      if (!bytes || !stat.isFile() || stat.nlink !== 1 || stat.size !== bytes.length || !readFileSync(path).equals(bytes))
        mismatch();
      expected.delete(file);
    }
  }
  visit(release);
  if (expected.size) mismatch();
}

export async function activate(installRoot, target, engineBin) {
  // Standalone rollback names a version; installs and reactivations have a verified bundle.
  const version = typeof target === "string" ? target : target.version;
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))
    throw new Error("Invalid release version");
  // Rollback can supply an aliased HOME independently of installTarball.
  const root = installRootAt(dirname(installRoot), basename(installRoot));
  const release = join(root, "releases", version);
  if (typeof target !== "string") checkRelease(root, release, target);
  const template = typeof target === "string"
    ? readFileSync(join(release, "admin/nmr"), "utf8")
    : target.files.get("admin/nmr").toString();
  const libexec = join(root, "libexec");
  directory(libexec);
  execFileSync(
    engineBin,
    ["layer", "link", join(release, "layer"), "--bin-dir", libexec, "--force"],
    { env: { ...process.env, HOME: dirname(root) }, stdio: "pipe" },
  );
  chmodSync(join(libexec, "nmr"), 0o700);
  put(
    join(root, "bin/nmr"),
    template.replace(/@(?:NODE|ROOT|ENTRY)@/g, (token) =>
      quote(
        token === "@NODE@"
          ? process.execPath
          : token === "@ROOT@"
            ? root
            : join(release, "admin/entry.ts"),
      ),
    ),
    true,
  );
  put(join(root, "current-version"), version + "\n");
  put(join(root, "engine-bin"), engineBin + "\n");
}

/**
 * The engine an upgrade should run with: undefined when the bundle brings another version of the engine numaru installed
 * itself, so that it gets installed. An engine the user chose, and one that is on disk already, is kept.
 */
export function engineForUpgrade(tarball, root, current) {
  const own = join(root, "engine", ".mitdol");
  // The installer writes the engine's real place; the home folder may be reached through a link.
  const real = (path) => (existsSync(path) ? realpathSync(path) : resolve(path));
  if (![own, real(own)].some((place) => resolve(current).startsWith(place + sep))) return current;
  const archive = [...verifyBundle(bytesOf(tarball)).files].find(
    ([name]) => name.startsWith("engine/") && name.endsWith(".tgz"),
  );
  if (!archive) return current;
  const { version } = JSON.parse(
    untar(archive[1]).get("package/package.json").toString(),
  );
  if (!existsSync(join(own, "releases", version))) return undefined;
  // As npx numaru does: the engine of that number on disk is kept only when it came from this archive.
  const record = join(root, "engine", "installed.json");
  const installed = existsSync(record) ? JSON.parse(readFileSync(record, "utf8"))[version] : undefined;
  const packaged = createHash("sha256").update(archive[1]).digest("hex");
  if (installed !== undefined && installed !== packaged)
    throw new Error(
      `The bundle holds an engine mitdol ${version} with different content than the installed mitdol ${version} (installed ${String(installed).slice(0, 12)}, bundle ${packaged.slice(0, 12)}). Nothing was installed.`,
    );
  // A release can still be on disk while the launcher selects another version.
  const reported = execFileSync(current, ["--version"], {
    encoding: "utf8",
    env: { ...process.env, HOME: join(root, "engine") },
  }).trim().split(/\s+/).at(-1);
  if (reported !== version)
    throw new Error(`The installed mitdol launcher reports ${reported} instead of ${version}. Nothing was installed.`);
  return current;
}

export async function installTarball(tarball, home, engineBin, { allowUnsigned = false, forward = false } = {}) {
  const bundle = verifyBundle(bytesOf(tarball));
  requireSigned(bundle, allowUnsigned);
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(bundle.version))
    throw new Error("Invalid release version");
  if (
    !engineBin &&
    ![...bundle.files.keys()].some(
      (name) => name.startsWith("engine/") && name.endsWith(".tgz"),
    )
  )
    throw new Error(
      "An engine is needed: use --engine-bin or a bundle with an engine.",
    );
  const selectedHome = resolve(home);
  mkdirSync(selectedHome, { recursive: true, mode: 0o700 });
  const root = installRootAt(selectedHome, ".numaru");
  const prior = existsSync(join(root, "current-version"))
    ? readFileSync(join(root, "current-version"), "utf8").trim()
    : undefined;
  if (existsSync(join(root, "releases", bundle.version)))
    throw new Error(`Release already installed: ${bundle.version}`);
  // An older release, signed as it may be, offered as an update would bring back what a newer one fixed.
  if (forward && prior !== undefined && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(prior) && !newer(bundle.version, prior))
    throw new Error(
      `The bundle holds numaru ${bundle.version}, which is older than the current ${prior}. An upgrade only goes forward; nothing was installed. To go back to the previous version, use nmr rollback.`,
    );
  directory(root);
  for (const name of ["releases", "staging", "agent"])
    directory(join(root, name));
  const stage = mkdtempSync(join(root, "staging", "release-"));
  chmodSync(stage, 0o700);
  try {
    for (const [name, data] of bundle.files) {
      const path = resolve(stage, name);
      const rel = relative(stage, path);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`))
        throw new Error("Unsafe bundle file path");
      let parent = dirname(path);
      const parents = [];
      while (parent !== stage) {
        parents.push(parent);
        parent = dirname(parent);
      }
      for (const dir of parents.reverse()) directory(dir);
      put(path, data);
    }
    put(join(stage, "MANIFEST.json"), manifestBytes(bundle));
    if (!engineBin) {
      const archive = [...bundle.files].find(
        ([name]) => name.startsWith("engine/") && name.endsWith(".tgz"),
      );
      const engineStage = mkdtempSync(join(tmpdir(), "numaru-engine-"));
      try {
        // The engine archive is kept intact for its own installer to verify.
        const engineArchive = join(stage, archive[0]);
        const engineFiles = untar(readFileSync(engineArchive));
        const names = [...engineFiles.keys()];
        if (
          names.some(
            (name) =>
              !name.startsWith("package/") || name.split("/").includes(".."),
          )
        )
          throw new Error("Unsafe engine archive path");
        for (const [name, bytes] of engineFiles)
          put(join(engineStage, name), bytes);
        const engineHome = join(root, "engine");
        directory(engineHome);
        const { installEngine } = await import(
          pathToFileURL(join(stage, "engine/install.mjs")).href
        );
        engineBin = await installEngine(engineStage, engineArchive, engineHome);
        // Which archive this engine came from: a later package with the same engine number is compared with it.
        const record = join(engineHome, "installed.json");
        const known = existsSync(record)
          ? JSON.parse(readFileSync(record, "utf8"))
          : {};
        known[
          JSON.parse(engineFiles.get("package/package.json").toString()).version
        ] = createHash("sha256")
          .update(readFileSync(engineArchive))
          .digest("hex");
        put(record, JSON.stringify(known, null, 2) + "\n");
      } finally {
        rmSync(engineStage, { recursive: true, force: true });
      }
    }
    engineBin = resolve(engineBin);
    execFileSync(engineBin, ["--version"], {
      stdio: "pipe",
      env: { ...process.env, HOME: dirname(root) },
    });
    const release = join(root, "releases", bundle.version);
    const { installPreset } = await import(
      pathToFileURL(join(stage, "layer/src/guard/preset.ts")).href
    );
    installPreset({ agentDir: join(root, "agent") });
    renameSync(stage, release);
    try {
      await activate(root, bundle, engineBin);
    } catch (error) {
      rmSync(release, { recursive: true, force: true });
      throw error;
    }
    if (prior && prior !== bundle.version)
      put(join(root, "previous-version"), prior + "\n");
    return { root, version: bundle.version };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const { values } = parseArgs({
      options: {
        tarball: { type: "string" },
        home: { type: "string" },
        "engine-bin": { type: "string" },
        "allow-unsigned": { type: "boolean", default: false },
      },
    });
    if (!values.tarball || !values.home)
      throw new Error(
        "Usage: install.mjs --tarball <tgz> --home <HOME> [--engine-bin <path>] [--allow-unsigned]",
      );
    const installed = await installTarball(
      values.tarball,
      values.home,
      values["engine-bin"],
      { allowUnsigned: values["allow-unsigned"] },
    );
    console.log(join(installed.root, "bin/nmr"));
    console.log(
      `Add ${join(installed.root, "bin")} to PATH yourself; shell profiles were not changed.`,
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
