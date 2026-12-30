import { createHash, createPublicKey, verify } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { releaseKeys } from "./release-keys.mjs";

export const hash = (data) => createHash("sha256").update(data).digest("hex");

/** A name from a bundle as it can be printed: controls and direction marks would be obeyed by the terminal, so they are escaped. */
export const shown = (name) =>
  // oxlint-disable-next-line no-control-regex
  String(name).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const changed = "The signature of the bundle does not fit its content: it was changed after it was signed. Nothing was installed.";

export function tar(files) {
  const blocks = [];
  for (const [name, data] of files) {
    if (Buffer.byteLength(name) > 100)
      throw new Error(`Archive path too long: ${name}`);
    const header = Buffer.alloc(512);
    header.write(name);
    for (const [offset, length, value] of [
      [100, 8, 0o600],
      [108, 8, 0],
      [116, 8, 0],
      [124, 12, data.length],
      [136, 12, 0],
    ])
      header.write(
        value.toString(8).padStart(length - 1, "0") + "\0",
        offset,
        length,
      );
    header.fill(32, 148, 156);
    header[156] = 48;
    header.write("ustar\0", 257);
    header.write("00", 263);
    const sum = header.reduce((a, b) => a + b, 0);
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

export function untar(bytes) {
  if (bytes.length > 256 * 1024 * 1024)
    throw new Error("Compressed archive exceeds limit");
  const raw = gunzipSync(bytes, { maxOutputLength: 256 * 1024 * 1024 });
  const files = new Map();
  let count = 0;
  let at = 0;
  while (at + 512 <= raw.length) {
    if (++count > 100000) throw new Error("Archive entry limit exceeded");
    const header = raw.subarray(at, at + 512);
    if (header.every((b) => b === 0)) {
      if (raw.subarray(at).some((b) => b !== 0)) throw new Error("The archive holds more after the end of the archive");
      return files;
    }
    const string = (start, length) =>
      header
        .subarray(start, start + length)
        .toString()
        .split("\0")[0];
    const prefix = string(345, 155);
    const name = (prefix ? prefix + "/" : "") + string(0, 100);
    if (
      name.startsWith("/") ||
      name.includes("\\") ||
      (header[156] === 53 ? name.replace(/\/$/, "") : name)
        .split("/")
        .some((p) => p === ".." || p === "." || p === "") ||
      name.includes("\0")
    )
      throw new Error(`Unsafe archive path: ${shown(name)}`);
    if (![0, 48, 53].includes(header[156]))
      throw new Error(
        `Links and special archive entries are forbidden: ${shown(name)}`,
      );
    const checksum = Number.parseInt(string(148, 8).trim(), 8);
    const actual = header.reduce(
      (sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b),
      0,
    );
    if (checksum !== actual) throw new Error("Invalid tar checksum");
    const size = Number.parseInt(string(124, 12), 8);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > raw.length)
      throw new Error("Invalid tar size");
    if (header[156] !== 53) {
      if (files.has(name)) throw new Error(`Duplicate archive entry: ${shown(name)}`);
      files.set(name, raw.subarray(at + 512, at + 512 + size));
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (raw.subarray(Math.min(at, raw.length)).some((b) => b !== 0)) throw new Error("The archive holds more after the end of the archive");
  return files;
}

/**
 * What a signature covers: the whole manifest without the signature itself, and so, through its checksums, every file.
 * The text is written anew from what was parsed, so that what is checked is what is used.
 */
export function signedText({ signature: _, ...manifest }) {
  return Buffer.from(`numaru bundle 1\n${JSON.stringify(manifest)}`);
}

/** The name of the key that signed the manifest, undefined without a signature. A signature that does not fit throws. */
export function signerOf(manifest, keys = releaseKeys) {
  if (manifest.signature === undefined) return undefined;
  const { key: name, value } = manifest.signature ?? {};
  const known = keys.find((key) => key.name === name);
  if (!known)
    throw new Error(
      `The bundle is signed with a key this version does not know (${shown(String(name).slice(0, 60))}). Nothing was installed.`,
    );
  // The fixed beginning of an Ed25519 public key in DER; the 32 bytes of the key follow.
  const key = createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(known.key, "base64"),
    ]),
    format: "der",
    type: "spki",
  });
  const signature = Buffer.from(String(value), "base64");
  // Base64 decoding passes over characters it does not know; only the one spelling of the 64 bytes is the signature.
  if (signature.length !== 64 || signature.toString("base64") !== value || !verify(null, signedText(manifest), key, signature))
    throw new Error(changed);
  return known.name;
}

/** Whether version a comes after version b, by the precedence of semver. */
export function newer(a, b) {
  const parse = (version) => {
    const [core, pre] = version.split(/-(.*)/s);
    return { core: core.split(".").map(BigInt), pre: pre === undefined ? undefined : pre.split(".") };
  };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] > y.core[i];
  if (x.pre === undefined || y.pre === undefined) return x.pre === undefined && y.pre !== undefined;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === q) continue;
    if (p === undefined || q === undefined) return q === undefined;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    return pn && qn ? BigInt(p) > BigInt(q) : pn !== qn ? qn : p > q;
  }
  return false;
}

const firstSigned = "2026.12.30-4";

/** Stops for a bundle nobody signed, unless the person asked for it, as with one they built themselves. */
export function requireSigned({ signedBy, version }, allowed) {
  if (signedBy !== undefined || allowed) return;
  // An older release is unsigned as it was published; one of a later number without a signature had it taken away or never was a release.
  if (!newer(firstSigned, version))
    throw new Error(
      `The bundle of numaru ${version} is not signed, though releases of this number are: it is not the release as it was published. It was changed, or somebody else built it. Nothing was installed. Add --allow-unsigned only for a bundle you built yourself.`,
    );
  throw new Error(
    `The bundle of numaru ${version} is not signed, so nobody can say who made it. Nothing was installed. Releases since ${firstSigned} are signed; for a bundle you built yourself, or an older release, add --allow-unsigned.`,
  );
}

export function verifyBundle(bytes, keys = releaseKeys) {
  const entries = untar(bytes);
  const roots = new Set([...entries.keys()].map((name) => name.split("/")[0]));
  if (roots.size !== 1) throw new Error("Bundle must have one top folder");
  const root = [...roots][0];
  const manifestBytes = entries.get(`${root}/MANIFEST.json`);
  if (!manifestBytes) throw new Error("Missing MANIFEST.json");
  const manifest = JSON.parse(manifestBytes.toString());
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(manifest.version) ||
    root !== `numaru-${manifest.version}` ||
    !manifest.files ||
    typeof manifest.files !== "object"
  )
    throw new Error("Invalid bundle manifest");
  // The signature covers the manifest as parsed. Its text is held to the one pack.mjs writes, so that keys given twice, other
  // spellings and anything else no signature covers cannot stand in a signed bundle for another reader to see.
  if (manifest.signature !== undefined && !manifestBytes.equals(Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)))
    throw new Error(changed);
  const files = new Map();
  for (const [name, data] of entries) {
    const relative = name.slice(root.length + 1);
    if (
      !relative ||
      relative.startsWith("/") ||
      relative.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new Error("Unsafe bundle relative path");
    if (relative === "MANIFEST.json") continue;
    const expected = manifest.files[relative];
    if (
      !expected ||
      expected.size !== data.length ||
      expected.sha256 !== hash(data)
    )
      throw new Error(`Manifest mismatch: ${shown(relative)}`);
    files.set(relative, data);
  }
  if (Object.keys(manifest.files).length !== files.size)
    throw new Error("Manifest file missing from bundle");
  for (const required of [
    "layer/layer.json",
    "layer/src/index.ts",
    "admin/entry.ts",
    "admin/nmr",
    "admin/install.mjs",
    "LICENSE",
    "NOTICE",
  ])
    if (!files.has(required))
      throw new Error(`Missing required file: ${required}`);
  const layer = JSON.parse(files.get("layer/layer.json").toString());
  if (layer.version !== manifest.version || layer.engine !== manifest.engine)
    throw new Error("Layer and manifest disagree");
  return { version: manifest.version, manifest, files, signedBy: signerOf(manifest, keys) };
}
