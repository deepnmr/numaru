import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyBundle } from "../../scripts/install/archive.mjs";

const root = join(import.meta.dir, "..", "..");
const read = (name: string) => readFileSync(join(root, name), "utf8");

test("the Windows launcher sends the same commands to the admin program and to the engine as the shell launcher", () => {
  const shell = read("bin/nmr");
  const windows = read("bin/nmr-windows.mjs");
  const [admin, engine] = [...shell.matchAll(/^ {2}([a-z|-]+)\) exec /gm)].map((found) => found[1]!.split("|"));
  expect(admin).toContain("doctor");
  expect(engine).toContain("--version");
  expect(/const admin = "([^"]+)"/.exec(windows)?.[1]?.split(" ")).toEqual(admin);
  expect(/const engineOnly = "([^"]+)"/.exec(windows)?.[1]?.split(" ")).toEqual(engine);
});

test("the batch file never reads an argument itself and has the line ends cmd expects", () => {
  const batch = read("bin/nmr.cmd");
  expect(batch.split("\r\n").filter((line) => !line.startsWith("::")).join("\n")).not.toMatch(/%~?[1-9]/);
  expect(batch.replaceAll("\r\n", "")).not.toContain("\n");
  for (const token of ["@NODE@", "@ROOT@", "@CODEPAGE@"]) expect(batch).toContain(token);
  // An upgrade rewrites the file while cmd is in it; only a text without a version stays the same.
  expect(batch).not.toContain("@ENTRY@");
  // Seen on Windows 11: with the exit on the same line (`& exit /b`) the exit code of the program is lost.
  expect(batch.trimEnd().split("\r\n").slice(-2)).toEqual(['"@NODE@" "@ROOT@\\libexec\\nmr-start.mjs" %*', "exit /b %errorlevel%"]);
});

test("a bundle carries both launchers", () => {
  const out = mkdtempSync(join(tmpdir(), "numaru-pack-"));
  try {
    const packed = execFileSync(process.execPath.endsWith("bun") ? "node" : process.execPath, [join(root, "scripts/pack.mjs"), "--out", out], { cwd: root, encoding: "utf8", env: { ...process.env, NUMARU_SIGN_WITH: "" } }).trim();
    const names = [...verifyBundle(readFileSync(packed)).files.keys()];
    for (const name of ["admin/nmr", "admin/nmr.cmd", "admin/nmr-windows.mjs", "admin/nmr-start.mjs", "admin/entry.ts"]) expect(names).toContain(name);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
