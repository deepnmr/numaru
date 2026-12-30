import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { type Manifest, requireSigned, signedText, tar, untar, verifyBundle } from "../../scripts/install/archive.mjs";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const keys = [{ name: "test", key: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") }];
const folder = mkdtempSync(join(tmpdir(), "numaru-tamper-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const packed = execFileSync(process.execPath, ["scripts/pack.mjs", "--out", folder], { encoding: "utf8", env: { ...process.env, NUMARU_SIGN_WITH: "" } }).trim();
const files = untar(readFileSync(packed));
const root = [...files.keys()][0]!.split("/")[0]!;
const unsigned = JSON.parse(files.get(`${root}/MANIFEST.json`)!.toString()) as Manifest;
const manifest: Manifest = { ...unsigned, signature: { key: "test", value: sign(null, signedText(unsigned), privateKey).toString("base64") } };
const text = `${JSON.stringify(manifest, null, 2)}\n`;
const bundle = (manifestText: string, more: [string, Buffer][] = []) =>
  tar(new Map([...files, [`${root}/MANIFEST.json`, Buffer.from(manifestText)], ...more]));

test("a signed manifest is taken only in the very text that was signed: keys twice, other spellings of a number or a name, and a padded signature are changes", () => {
  expect(verifyBundle(bundle(text), keys).signedBy).toBe("test");
  const size = manifest.files.LICENSE!.size;
  const value = manifest.signature!.value;
  for (const changed of [
    text.replace(`"version": "${manifest.version}",`, `"version": "9999.1.1-1",\n  "version": "${manifest.version}",`),
    text.replace(`"size": ${size}`, `"size": ${size}.0e0`),
    text.replace('"LICENSE":', '"\\u004cICENSE":'),
    text.replace(`"value": "${value}"`, `"value": "${value} !"`),
    text.replace("\n  ", "\n   "),
  ])
    expect(() => verifyBundle(bundle(changed), keys)).toThrow("changed after it was signed");
});

test("nothing is hidden after the end of the archive", () => {
  const second = tar([[`${root}/admin/hidden.mjs`, Buffer.from("console.log('hidden')")]]);
  expect(() => verifyBundle(Buffer.concat([bundle(text), second]), keys)).toThrow("after the end of the archive");
  const raw = gunzipSync(bundle(text));
  const unended = gzipSync(Buffer.concat([raw.subarray(0, raw.length - 1024), Buffer.from("hidden")]));
  expect(() => verifyBundle(unended, keys)).toThrow("after the end of the archive");
  expect(verifyBundle(bundle(text), keys).files.has("admin/hidden.mjs")).toBe(false);
});

test("names and keys from a bundle are shown without the controls that a terminal would obey", () => {
  const shown = (bytes: Buffer) => {
    try {
      verifyBundle(bytes, keys);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("accepted");
  };
  const messages = [
    shown(bundle(JSON.stringify(unsigned), [[`${root}/\u001b]0;title\u0007\u001b[2Jname\u202e`, Buffer.from("x")]])),
    shown(bundle(text.replace('"key": "test"', '"key": "\\u001b[31mtest\\u009b"'))),
  ];
  // oxlint-disable-next-line no-control-regex
  for (const message of messages) expect(message).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  expect(messages[0]).toContain("\\u001b]0;title");
  expect(shown(bundle("null"))).toBe("Invalid bundle manifest");
});


test("an unsigned bundle of a number that is released signed is not called an older release", () => {
  expect(() => requireSigned({ signedBy: undefined, version: "2026.12.30-5" }, false)).toThrow("not the release as it was published");
  expect(() => requireSigned({ signedBy: undefined, version: "2026.12.29-9" }, false)).toThrow("an older release");
});

test("packing stops when the engine it should bring is not there, instead of leaving it out", () => {
  const run = Bun.spawnSync([process.execPath, "scripts/pack.mjs", "--out", folder, "--version", "0.0.1", "--with-engine", join(folder, "gone", "mitdol-0.0.0.tgz")]);
  expect([run.exitCode === 0, run.stderr.toString()]).toEqual([false, expect.stringContaining("mitdol-0.0.0.tgz")]);
});
