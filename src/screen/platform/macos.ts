import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  copyFileSync,
  linkSync,
  mkdtempSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensurePrivateDir,
  writePrivateFile,
} from "../../core/private-files.ts";
import type { CheckCommand, Launcher } from "../backend.ts";
const exec = promisify(execFile);
export const sources = fileURLToPath(
  new URL("../../../native/screen-helper/macos/", import.meta.url),
);
export const helperName = "screen-macos-" + process.arch;
export const signingId = "org.numaru.screen-helper";
export const digest = (p: string) =>
  createHash("sha256").update(readFileSync(p)).digest("hex");
const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME };
const compilerPaths = [
  "/Library/Developer/CommandLineTools/usr/bin/swiftc",
  "/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc",
];
function trusted(path: string) {
  const st = lstatSync(path);
  if (
    !st.isFile() ||
    ![0, process.getuid?.()].includes(st.uid) ||
    (st.mode & 0o022) !== 0
  )
    throw Error("Untrusted screen helper");
}
function swiftFiles(dir = sources) {
  return readdirSync(dir)
    .filter((n) => n.endsWith(".swift"))
    .sort();
}
export function sourceHash(dir = sources) {
  const h = createHash("sha256");
  for (const name of swiftFiles(dir)) {
    h.update(name + "\0");
    h.update(digest(join(dir, name)));
  }
  return h.digest("hex");
}
function publish(
  temp: string,
  output: string,
  force: boolean,
  expected: string,
  source: string,
) {
  trusted(temp);
  if (digest(temp) !== expected)
    throw Error("Screen helper integrity check failed.");
  // An atomic no-clobber link also protects against another install winning a race.
  if (force) renameSync(temp, output);
  else linkSync(temp, output);
  writePrivateFile(output + ".sha256", expected);
  writePrivateFile(output + ".source", source);
}
export async function build(
  dir: string,
  check: CheckCommand,
  compilers = compilerPaths,
  force = false,
) {
  const output = join(ensurePrivateDir(dir), helperName);
  if (existsSync(output) && !force)
    throw Error(
      "Screen helper already exists. Use nmr screen build-helper --force to replace it. You may need to grant Accessibility and Screen Recording again.",
    );
  const compiler = compilers.find((p) => existsSync(p));
  if (!compiler)
    throw Error(
      "Install a build with a signed screen helper or install Command Line Tools, then run nmr screen build-helper.",
    );

  const staging = ensurePrivateDir(mkdtempSync(join(dir, ".build-")));
  const temp = join(staging, helperName);
  const files = swiftFiles();
  try {
    const snapshot = sourceHash();
    for (const name of files) {
      trusted(join(sources, name));
      const copy = join(staging, name);
      copyFileSync(join(sources, name), copy, 1);
      trusted(copy);
    }
    const sdk = compiler.startsWith("/Library/")
      ? "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"
      : "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk";
    const args = [
      "-sdk",
      sdk,
      "-module-name",
      "NumaruScreenHelper",
      "-whole-module-optimization",
      ...files,
      "-o",
      temp,
    ];
    await check(compiler, args);
    if (snapshot !== sourceHash(staging)) throw Error("Screen sources changed");
    await exec(compiler, args, {
      cwd: staging,
      env: {
        ...env,
        CLANG_MODULE_CACHE_PATH: join(dir, "modules"),
        ZERO_AR_DATE: "1",
      },
      timeout: 120000,
    });
    chmodSync(temp, 0o700);
    for (const a of [
      [
        "--sign",
        "-",
        "--identifier",
        signingId,
        "--timestamp=none",
        "--force",
        temp,
      ],
      ["--verify", "--strict", temp],
    ]) {
      await check("/usr/bin/codesign", a);
      await exec("/usr/bin/codesign", a, { env, timeout: 10000 });
    }
    if (sourceHash(staging) !== snapshot) throw Error("Screen sources changed");
    publish(temp, output, force, digest(temp), snapshot);
    return output;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
export async function launcher(
  root: string,
  check: CheckCommand,
  prebuilt = join(sources, helperName),
  compilers = compilerPaths,
): Promise<Launcher> {
  const cwd = ensurePrivateDir(join(root, "screen"));
  const file = join(cwd, helperName);
  if (!existsSync(file) && existsSync(prebuilt)) {
    const expected = metadata(prebuilt);
    const temp = file + "." + randomUUID();
    try {
      copyFileSync(prebuilt, temp, 1);
      chmodSync(temp, 0o700);
      await verifyBinary(temp, check, expected.sha);
      publish(temp, file, false, expected.sha, expected.source);
    } finally {
      rmSync(temp, { force: true });
    }
  } else if (!existsSync(file)) {
    if (!compilers.some((c) => existsSync(c)))
      throw Error(
        "Install a build with a signed screen helper or install Command Line Tools, then run nmr screen build-helper.",
      );
    throw Error("Run nmr screen build-helper before using screen control.");
  }
  const verified = await verify(file, check);
  const { connectMac } = await import("./launchd.ts");
  return {
    file,
    args: [],
    cwd,
    env,
    connect: (fault) => connectMac(cwd, file, check, fault, verified),
  };
}
function metadata(file: string) {
  trusted(file);
  trusted(file + ".source");
  const source = sourceHash();
  if (readFileSync(file + ".source", "utf8").trim() !== source)
    throw Error(
      "Screen helper source changed. Review this release, then run nmr screen build-helper --force. You may need to grant permissions again.",
    );
  trusted(file + ".sha256");
  return { sha: readFileSync(file + ".sha256", "utf8").trim(), source };
}
export async function verify(file: string, check: CheckCommand) {
  return verifyBinary(file, check, metadata(file).sha);
}
async function verifyBinary(
  file: string,
  check: CheckCommand,
  expected: string,
) {
  trusted(file);
  if (digest(file) !== expected)
    throw Error("Screen helper integrity check failed.");
  const args = ["--verify", "--strict", `-R=identifier "${signingId}"`, file];
  await check("/usr/bin/codesign", args);
  await exec("/usr/bin/codesign", args, { env, timeout: 5000 });
  if (digest(file) !== expected)
    throw Error("Screen helper integrity check failed.");
  return expected;
}
