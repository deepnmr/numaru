import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash, type Manifest, requireSigned, signedText, signerOf, tar, untar, verifyBundle } from "../../scripts/install/archive.mjs";
import { releaseKeys } from "../../scripts/install/release-keys.mjs";

const pair = (name: string) => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, known: { name, key: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") } };
};
const own = pair("test");
const signed = (manifest: Manifest, name = "test", key: KeyObject = own.privateKey): Manifest => ({
  ...manifest,
  signature: { key: name, value: sign(null, signedText(manifest), key).toString("base64") },
});

test("a signature covers every file through the manifest; a changed bundle, a foreign key and a wrong key are refused", () => {
  const folder = mkdtempSync(join(tmpdir(), "numaru-sign-"));
  try {
    const path = execFileSync(process.execPath, ["scripts/pack.mjs", "--out", folder], { encoding: "utf8", env: { ...process.env, NUMARU_SIGN_WITH: "" } }).trim();
    const files = untar(readFileSync(path));
    const root = [...files.keys()][0]!.split("/")[0]!;
    const manifest = JSON.parse(files.get(`${root}/MANIFEST.json`)!.toString()) as Manifest;
    const packed = (next: Manifest, changed: [string, Buffer][] = []) =>
      tar(new Map([...files, ...changed.map(([name, data]) => [`${root}/${name}`, data] as const), [`${root}/MANIFEST.json`, Buffer.from(`${JSON.stringify(next, null, 2)}\n`)]]));
    const keys = [own.known];

    expect(verifyBundle(packed(manifest), keys).signedBy).toBeUndefined();
    expect(verifyBundle(packed(signed(manifest)), keys).signedBy).toBe("test");

    const evil = Buffer.from("changed");
    const forged = { ...signed(manifest), files: { ...manifest.files, LICENSE: { sha256: hash(evil), size: evil.length } } };
    expect(() => verifyBundle(packed(forged, [["LICENSE", evil]]), keys)).toThrow("does not fit its content");
    expect(() => verifyBundle(packed(signed(manifest), [["LICENSE", evil]]), keys)).toThrow("Manifest mismatch");
    expect(() => verifyBundle(packed({ ...signed(manifest), engine: "^0.0.1" }), keys)).toThrow();
    expect(() => verifyBundle(packed(signed(manifest, "test", pair("x").privateKey)), keys)).toThrow("does not fit its content");
    expect(() => verifyBundle(packed(signed(manifest, "other")), keys)).toThrow("a key this version does not know");
    for (const signature of [null, {}, { key: "test" }, { key: "test", value: "AAAA" }, "test"])
      expect(() => signerOf({ ...manifest, signature } as Manifest, keys)).toThrow();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a bundle nobody signed installs only when the person says so, and leaves nothing behind when refused", () => {
  expect(() => requireSigned({ signedBy: undefined, version: "1.0.0" }, false)).toThrow("--allow-unsigned");
  requireSigned({ signedBy: undefined, version: "1.0.0" }, true);
  requireSigned({ signedBy: "test", version: "1.0.0" }, false);
  const folder = mkdtempSync(join(tmpdir(), "numaru-unsigned-"));
  try {
    const path = execFileSync(process.execPath, ["scripts/pack.mjs", "--out", folder], { encoding: "utf8", env: { ...process.env, NUMARU_SIGN_WITH: "" } }).trim();
    const run = spawnSync("node", ["scripts/install/install.mjs", "--tarball", path, "--home", join(folder, "home"), "--engine-bin", process.execPath], { encoding: "utf8" });
    expect([run.status, run.stderr.includes("is not signed"), existsSync(join(folder, "home"))]).toEqual([1, true, false]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("packing stops when the program that signs answers with a key or a signature this version would refuse", () => {
  const folder = mkdtempSync(join(tmpdir(), "numaru-signer-"));
  try {
    const signer = join(folder, "signer");
    writeFileSync(signer, `#!/bin/sh\ncat >/dev/null\nprintf '{"key":"${releaseKeys[0]!.name}","value":"%s"}' "${Buffer.alloc(64).toString("base64")}"\n`, { mode: 0o700 });
    const run = spawnSync("node", ["scripts/pack.mjs", "--out", folder], { encoding: "utf8", env: { ...process.env, NUMARU_SIGN_WITH: signer } });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("does not fit its content");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the release keys are whole and different", () => {
  expect(releaseKeys.map(({ key }) => Buffer.from(key, "base64").length)).toEqual([32, 32]);
  expect(new Set(releaseKeys.flatMap(({ name, key }) => [name, key])).size).toBe(4);
});
