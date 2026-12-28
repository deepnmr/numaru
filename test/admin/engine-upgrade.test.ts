import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash, tar } from "../../scripts/install/archive.mjs";
import { engineForUpgrade } from "../../scripts/install/install.mjs";

function bundle(dir: string, engine?: string): string {
  const version = "2026.12.29-1";
  const files = new Map<string, Buffer>(
    ["layer/src/index.ts", "admin/entry.ts", "admin/nmr", "admin/install.mjs", "LICENSE", "NOTICE"].map((name) => [name, Buffer.from("x")]),
  );
  files.set("layer/layer.json", Buffer.from(JSON.stringify({ version, engine: "^1.4.0" })));
  if (engine) files.set(`engine/mitdol-${engine}.tgz`, tar(new Map([["package/package.json", Buffer.from(JSON.stringify({ version: engine }))]])));
  const listed = Object.fromEntries([...files].map(([name, data]) => [name, { sha256: hash(data), size: data.length }]));
  files.set("MANIFEST.json", Buffer.from(JSON.stringify({ version, engine: "^1.4.0", files: listed })));
  const path = join(dir, `numaru-${engine ?? "none"}.tgz`);
  writeFileSync(path, tar(new Map([...files].map(([name, data]) => [`numaru-${version}/${name}`, data]))));
  return path;
}

test("an upgrade installs the engine of the bundle only when numaru owns the engine and lacks that version", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-engine-")));
  try {
    const own = join(dir, "engine", ".mitdol");
    mkdirSync(join(own, "releases", "0.1.2"), { recursive: true });
    const current = join(own, "bin", "mitdol");
    expect(engineForUpgrade(bundle(dir, "2026.12.28-1"), dir, current)).toBeUndefined();
    expect(engineForUpgrade(bundle(dir, "0.1.2"), dir, current)).toBe(current);
    expect(engineForUpgrade(bundle(dir), dir, current)).toBe(current);
    expect(engineForUpgrade(bundle(dir, "2026.12.28-1"), dir, "/opt/mitdol")).toBe("/opt/mitdol");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
