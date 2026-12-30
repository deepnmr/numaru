import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hash, signedText, tar } from "../../scripts/install/archive.mjs";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
const version = "2.0.0";

function packageAt(dir: string, launcher = "new @ENTRY@") {
  const engine = "^1.0.0";
  const files = new Map([
    ["layer/layer.json", Buffer.from(JSON.stringify({ version, engine }))],
    ["layer/src/index.ts", Buffer.from("export default 1")],
    ["layer/src/guard/preset.ts", Buffer.from("export function installPreset() {}")],
    ["admin/nmr", Buffer.from(launcher)],
    ["admin/entry.ts", Buffer.from("export {}")],
    ["admin/install.mjs", Buffer.from("export {}")],
    ["LICENSE", Buffer.from("license")],
    ["NOTICE", Buffer.from("notice")],
  ]);
  const listed = Object.fromEntries([...files].map(([name, data]) => [name, { sha256: hash(data), size: data.length }]));
  const manifest = { version, engine, files: listed };
  const signature = { key: "test", value: sign(null, signedText(manifest), privateKey).toString("base64") };
  files.set("MANIFEST.json", Buffer.from(`${JSON.stringify({ ...manifest, signature }, null, 2)}\n`));
  writeFileSync(join(dir, `numaru-${version}.tgz`), tar([...files].map(([name, data]) => [`numaru-${version}/${name}`, data] as const)));
}

test.each(["launcher", "layer", "extra module", "missing", "linked file", "linked directory", "different signed build", "unchanged"])(
  "npx checks the inactive release before linking: %s",
  (change) => {
    const home = mkdtempSync(join(tmpdir(), "numaru-reactivate-"));
    try {
      const root = join(home, ".numaru");
      const release = join(root, "releases", version);
      const engine = join(home, "engine");
      writeFileSync(engine, '#!/bin/sh\nif [ "$1" = layer ]; then echo "$3" > "$5/nmr"; fi\n', { mode: 0o700 });
      copyFileSync("npm/numaru.mjs", join(home, "numaru.mjs"));
      for (const file of ["archive.mjs", "install.mjs"]) copyFileSync(`scripts/install/${file}`, join(home, file));
      writeFileSync(join(home, "release-keys.mjs"), `export const releaseKeys = [{name:"test", key:"${key}"}];`);
      packageAt(home);
      const run = () => spawnSync("node", [join(home, "numaru.mjs"), "--home", home, "--engine-bin", engine], {
        encoding: "utf8", env: { HOME: home, PATH: process.env.PATH },
      });
      const installed = run();
      expect(installed.status, installed.stderr).toBe(0);
      writeFileSync(join(root, "current-version"), "1.0.0\n");
      writeFileSync(join(root, "previous-version"), "0.9.0\n");
      writeFileSync(join(root, "bin/nmr"), "old launcher");
      writeFileSync(join(root, "libexec/nmr"), "old layer");
      switch (change) {
        case "launcher": writeFileSync(join(release, "admin/nmr"), "bad @ENTRY@"); break;
        case "layer": writeFileSync(join(release, "layer/src/index.ts"), "export default 2"); break;
        case "extra module": writeFileSync(join(release, "layer/src/extra.ts"), "export {}"); break;
        case "missing": rmSync(join(release, "admin/entry.ts")); break;
        case "linked file":
        case "linked directory": {
          const path = join(release, change === "linked file" ? "admin/nmr" : "layer");
          renameSync(path, join(home, "original"));
          symlinkSync(join(home, "original"), path);
          break;
        }
        case "different signed build": packageAt(home, "other @ENTRY@"); break;
      }
      const result = run();
      const read = (name: string) => readFileSync(join(root, name), "utf8");
      if (change === "unchanged") {
        expect(result.status, result.stderr).toBe(0);
        expect(read("current-version")).toBe(`${version}\n`);
        expect(read("previous-version")).toBe("1.0.0\n");
        expect(read("bin/nmr")).toContain(`${version}/admin/entry.ts`);
        expect(read("libexec/nmr")).toContain(`${version}/layer`);
      } else {
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain("does not match");
        expect(read("current-version")).toBe("1.0.0\n");
        expect(read("previous-version")).toBe("0.9.0\n");
        expect(read("bin/nmr")).toBe("old launcher");
        expect(read("libexec/nmr")).toBe("old layer");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
