import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoSync, runExport } from "../../src/admin/models.ts";
import { findExecutable } from "../../src/admin/doctor.ts";
import { schemaProblems } from "../../src/core/schema.ts";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { tar, untar } from "../../scripts/install/archive.mjs";
import { activate, installTarball } from "../../scripts/install/install.mjs";
import { execFileSync } from "node:child_process";

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "numaru-platform-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

test("automatic sync never executes a custom settings command; explicit sync preserves it", async () => {
  const dir = temp();
  writePrivateFile(
    join(dir, "layer-data/numaru/settings.json"),
    JSON.stringify({ models: { sync: { command: "custom-exporter" } } }),
  );
  let calls = 0;
  const run = async (command: string) => {
    calls++;
    expect(command).toBe("custom-exporter");
    return { code: 127, stdout: "" };
  };
  expect((await autoSync(dir, run)).status).toBe("failed");
  expect(calls).toBe(0);
  await autoSync(dir, run, false);
  expect(calls).toBe(1);
});

test("export runner strips provider environment and bounds output", async () => {
  const previous = process.env.NUMARU_TEST_CREDENTIAL;
  try {
    process.env.NUMARU_TEST_CREDENTIAL = "fixture-only";
    expect(
      await runExport(process.execPath, [
        "-e",
        "process.stdout.write(String(process.env.NUMARU_TEST_CREDENTIAL))",
      ]),
    ).toEqual({ code: 0, stdout: "undefined" });
    expect(
      (
        await runExport(process.execPath, [
          "-e",
          "process.stdout.write('x'.repeat(5*1024*1024))",
        ])
      ).code,
    ).not.toBe(0);
  } finally {
    if (previous === undefined) delete process.env.NUMARU_TEST_CREDENTIAL;
    else process.env.NUMARU_TEST_CREDENTIAL = previous;
  }
});

test("archive rejects empty components and doctor ignores relative PATH and inherited schema keys", () => {
  for (const name of ["folder//file", "folder/", "folder/./file"])
    expect(() => untar(tar([[name, Buffer.from("fixture")]]))).toThrow(
      "Unsafe archive path",
    );
  const dir = temp();
  writeFileSync(join(dir, "fixture-tool"), "fixture");
  chmodSync(join(dir, "fixture-tool"), 0o700);
  expect(findExecutable("fixture-tool", `:${dir}`)).toBe(
    join(dir, "fixture-tool"),
  );
  expect(findExecutable("fixture-tool", ".")).toBeUndefined();
  expect(
    schemaProblems(JSON.parse('{"constructor":true,"__proto__":{}}'), {
      type: "object",
      additionalProperties: false,
      properties: {},
    }),
  ).toHaveLength(2);
});

test("rollback validates version before invoking an engine", async () => {
  await expect(
    activate(temp(), "invalid/version", "unused-fixture-engine"),
  ).rejects.toThrow("Invalid release version");
});

test("failed preset installation leaves no active release and permits retry", async () => {
  const dir = temp();
  const bundlePath = execFileSync(
    process.execPath,
    ["scripts/pack.mjs", "--out", dir],
    { encoding: "utf8" },
  ).trim();
  const files = untar(readFileSync(bundlePath));
  const prefix = [...files.keys()][0]!.split("/")[0]!;
  const key = "layer/src/guard/preset.ts";
  const body = Buffer.from(
    "export function installPreset() { throw new Error('fixture preset failure'); }\n",
  );
  files.set(`${prefix}/${key}`, body);
  const manifestKey = `${prefix}/MANIFEST.json`;
  const manifest = JSON.parse(files.get(manifestKey)!.toString());
  const { hash } = await import("../../scripts/install/archive.mjs");
  manifest.files[key] = { size: body.length, sha256: hash(body) };
  files.set(manifestKey, Buffer.from(JSON.stringify(manifest)));
  writeFileSync(bundlePath, tar(files));
  for (let index = 0; index < 2; index++)
    await expect(
      installTarball(bundlePath, join(dir, "home"), process.execPath, { allowUnsigned: true }),
    ).rejects.toThrow("fixture preset failure");
  expect(() =>
    readFileSync(join(dir, "home/.numaru/current-version")),
  ).toThrow();
});
