import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { tar, untar, verifyBundle } from "../../scripts/install/archive.mjs";

test("bundle verifier rejects tampering, missing manifest, traversal, absolute paths, and symlinks", () => {
  const folder = mkdtempSync(join(tmpdir(), "numaru-verify-"));
  try {
    const path = execFileSync(
      process.execPath,
      ["scripts/pack.mjs", "--out", folder],
      { encoding: "utf8" },
    ).trim();
    const bytes = readFileSync(path);
    expect(verifyBundle(bytes).version).toBe(
      JSON.parse(readFileSync("package.json", "utf8")).version,
    );
    const files = untar(bytes);
    const prefix = [...files.keys()][0]!.split("/")[0]!;
    const license = Buffer.from(files.get(`${prefix}/LICENSE`)!);
    license[0] = license[0] === 88 ? 89 : 88;
    files.set(`${prefix}/LICENSE`, license);
    expect(() => verifyBundle(tar(files))).toThrow("Manifest mismatch");
    files.delete(`${prefix}/MANIFEST.json`);
    expect(() => verifyBundle(tar(files))).toThrow("Missing MANIFEST");
    for (const name of [`${prefix}/../escape`, "/absolute"])
      expect(() => verifyBundle(tar([[name, Buffer.from("bad")]]))).toThrow(
        "Unsafe archive path",
      );
    const raw = gunzipSync(tar([[`${prefix}/link`, Buffer.from("")]]));
    raw[156] = 50;
    expect(() => verifyBundle(gzipSync(raw))).toThrow("Links and special");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
