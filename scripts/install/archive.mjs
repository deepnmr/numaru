import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

export const hash = (data) => createHash("sha256").update(data).digest("hex");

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
  for (let at = 0; at + 512 <= raw.length;) {
    if (++count > 100000) throw new Error("Archive entry limit exceeded");
    const header = raw.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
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
      throw new Error(`Unsafe archive path: ${name}`);
    if (![0, 48, 53].includes(header[156]))
      throw new Error(
        `Links and special archive entries are forbidden: ${name}`,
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
      if (files.has(name)) throw new Error(`Duplicate archive entry: ${name}`);
      files.set(name, raw.subarray(at + 512, at + 512 + size));
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

export function verifyBundle(bytes) {
  const entries = untar(bytes);
  const roots = new Set([...entries.keys()].map((name) => name.split("/")[0]));
  if (roots.size !== 1) throw new Error("Bundle must have one top folder");
  const root = [...roots][0];
  const manifestBytes = entries.get(`${root}/MANIFEST.json`);
  if (!manifestBytes) throw new Error("Missing MANIFEST.json");
  const manifest = JSON.parse(manifestBytes.toString());
  if (
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(manifest.version) ||
    root !== `numaru-${manifest.version}` ||
    !manifest.files ||
    typeof manifest.files !== "object"
  )
    throw new Error("Invalid bundle manifest");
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
      throw new Error(`Manifest mismatch: ${relative}`);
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
  return { version: manifest.version, manifest, files };
}
