import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { tar, untar, verifyBundle } from "../../scripts/install/archive.mjs";

const required = [
  "README.md",
  "README.ko.md",
  "docs/INSTALL.md",
  "docs/KNOWN-LIMITS.md",
  "docs/KNOWN-LIMITS.ko.md",
];

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
const anchor = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replaceAll(" ", "-");

/** Every relative link of the documents shipped outside the layer source, with what it fails to reach. */
function brokenLinks(files: Map<string, Buffer>): string[] {
  const broken: string[] = [];
  for (const [name, data] of files) {
    if (!name.endsWith(".md") || name.startsWith("layer/")) continue;
    for (const [, link] of data.toString().matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link!)) continue;
      const [path, fragment] = link!.split("#");
      const target = path ? normalize(join(dirname(name), path)) : name;
      const text = files.get(target)?.toString();
      if (text === undefined) broken.push(`${name} -> ${link}`);
      else if (
        fragment &&
        !text
          .split("\n")
          .some(
            (line) =>
              /^#+ /.test(line) &&
              anchor(line.replace(/^#+ /, "")) === decodeURIComponent(fragment),
          )
      )
        broken.push(`${name} -> ${link} (no such heading)`);
    }
  }
  return broken;
}

test("the npm package and the bundle inside it hold the documents their own documents link to", () => {
  const folder = mkdtempSync(join(tmpdir(), "numaru-pack-docs-"));
  try {
    const engine = join(folder, "mitdol-9.9.9.tgz");
    writeFileSync(
      engine,
      tar([
        [
          "package/package.json",
          Buffer.from(JSON.stringify({ name: "mitdol", version: "9.9.9" })),
        ],
      ]),
    );
    const packed = execFileSync(
      process.execPath,
      ["scripts/pack-npm.mjs", "--engine", engine, "--out", folder],
      { encoding: "utf8" },
    ).trim();
    const outer = new Map<string, Buffer>();
    for (const [name, data] of untar(readFileSync(packed)))
      outer.set(name.replace(/^package\//, ""), data);
    const bundle = [...outer.keys()].find((name) => name.endsWith(".tgz"))!;
    const inner: Map<string, Buffer> = verifyBundle(outer.get(bundle)!).files;
    for (const [layer, files] of [
      ["npm package", outer],
      ["bundle", inner],
    ] as const) {
      expect(
        required.filter((name) => !files.has(name)).map((name) => `${layer}: ${name}`),
      ).toEqual([]);
      expect(brokenLinks(files).map((link) => `${layer}: ${link}`)).toEqual([]);
      for (const name of files.keys())
        // The code that sweeps old proof is shipped, the proof of this project is not.
        expect(/CHECKLIST|GAPS|PROGRESS|security\/|evidence/.test(name.replace("src/evidence/", "")) ? name : "").toBe("");
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}, 120_000);
