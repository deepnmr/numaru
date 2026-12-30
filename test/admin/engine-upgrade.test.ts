import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash, tar, untar } from "../../scripts/install/archive.mjs";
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

test.each([
  { reason: "unsigned release without consent", args: [], reported: "0.1.2", error: "is not signed" },
  { reason: "conflicting archive", args: ["--allow-unsigned"], reported: "0.1.2", error: "mitdol 0.1.2 with different content" },
  { reason: "wrong launcher version", args: ["--allow-unsigned"], reported: "0.1.1", error: "reports 0.1.1 instead of 0.1.2" },
])("npx refuses rollback reactivation: $reason", ({ args, reported, error }) => {
  const dir = mkdtempSync(join(tmpdir(), "numaru-reactivate-"));
  try {
    const version = "2026.12.29-1";
    const root = join(dir, ".numaru");
    const release = join(root, "releases", version);
    mkdirSync(join(release, "admin"), { recursive: true });
    writeFileSync(join(release, "admin/nmr"), "replacement");
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin/nmr"), "original");
    writeFileSync(join(root, "current-version"), "1.0.0\n");
    writeFileSync(join(root, "previous-version"), `${version}\n`);
    const engine = launcher(join(root, "engine", ".mitdol"), reported);
    writeFileSync(join(root, "engine-bin"), engine);
    if (reported === "0.1.2")
      writeFileSync(join(root, "engine/installed.json"), JSON.stringify({ "0.1.2": hash(Buffer.from("another archive")) }));
    const pkg = join(dir, "package");
    mkdirSync(pkg);
    copyFileSync(bundle(dir, "0.1.2"), join(pkg, `numaru-${version}.tgz`));
    copyFileSync("npm/numaru.mjs", join(pkg, "numaru.mjs"));
    for (const file of ["archive.mjs", "install.mjs"])
      symlinkSync(realpathSync(`scripts/install/${file}`), join(pkg, file));
    const result = spawnSync("node", [join(pkg, "numaru.mjs"), "--home", dir, ...args], {
      encoding: "utf8",
      env: { HOME: dir, PATH: process.env.PATH },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(error);
    expect(readFileSync(join(root, "previous-version"), "utf8")).toBe(`${version}\n`);
    expect(readFileSync(join(root, "engine-bin"), "utf8")).toBe(engine);
    expect(readFileSync(join(root, "current-version"), "utf8")).toBe("1.0.0\n");
    expect(readFileSync(join(root, "bin/nmr"), "utf8")).toBe("original");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function launcher(own: string, version: string) {
  mkdirSync(join(own, "bin"), { recursive: true });
  const current = join(own, "bin", "mitdol");
  writeFileSync(current, `#!/bin/sh\nif [ "$1" = --version ]; then echo mitdol ${version}; exit; fi\n[ "$1 $2" = "layer link" ] || exit 1\n: > "$5/nmr"\n`, { mode: 0o700 });
  return current;
}

test("an upgrade installs the engine of the bundle only when numaru owns the engine and lacks that version", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-engine-")));
  try {
    const own = join(dir, "engine", ".mitdol");
    mkdirSync(join(own, "releases", "0.1.2"), { recursive: true });
    const current = launcher(own, "0.1.2");
    expect(engineForUpgrade(bundle(dir, "2026.12.28-1"), dir, current)).toBeUndefined();
    expect(engineForUpgrade(bundle(dir, "0.1.2"), dir, current)).toBe(current);
    expect(engineForUpgrade(bundle(dir), dir, current)).toBe(current);
    expect(engineForUpgrade(bundle(dir, "2026.12.28-1"), dir, "/opt/mitdol")).toBe("/opt/mitdol");
    // A home folder reached through a link names the same engine.
    symlinkSync(dir, `${dir}-link`);
    expect(engineForUpgrade(bundle(dir, "2026.12.28-1"), `${dir}-link`, current)).toBeUndefined();
  } finally {
    rmSync(`${dir}-link`, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an upgrade keeps an installed engine of the bundle's number only when it came from the same archive", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-engine-")));
  try {
    const own = join(dir, "engine", ".mitdol");
    mkdirSync(join(own, "releases", "0.1.2"), { recursive: true });
    const current = launcher(own, "0.1.2");
    const path = bundle(dir, "0.1.2");
    const archive = untar(readFileSync(path)).get("numaru-2026.12.29-1/engine/mitdol-0.1.2.tgz")!;
    const record = (sha256: string) => writeFileSync(join(dir, "engine", "installed.json"), JSON.stringify({ "0.1.2": sha256 }));
    record(hash(archive));
    expect(engineForUpgrade(path, dir, current)).toBe(current);
    launcher(own, "0.1.1");
    expect(() => engineForUpgrade(path, dir, current)).toThrow("reports 0.1.1 instead of 0.1.2");
    launcher(own, "0.1.2");
    record(hash(Buffer.from("another archive")));
    expect(() => engineForUpgrade(path, dir, current)).toThrow("mitdol 0.1.2 with different content");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
