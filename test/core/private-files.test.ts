import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensurePrivateDir,
  isRecord,
  readJsonFile,
  writePrivateFile,
} from "../../src/core/private-files.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "numaru-private-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const mode = (path: string) => statSync(path).mode & 0o777;

test("files are written 0600 in 0700 folders and leave no temporary file", () => {
  const file = join(dir, "a", "b", "data.json");
  writePrivateFile(file, '{"n":1}');
  writePrivateFile(file, '{"n":2}');
  expect(readFileSync(file, "utf8")).toBe('{"n":2}');
  expect(mode(file)).toBe(0o600);
  expect(mode(join(dir, "a", "b"))).toBe(0o700);
  expect(readdirSync(join(dir, "a", "b"))).toEqual(["data.json"]);
});

test("a loose existing folder is tightened, a link is refused", () => {
  const loose = join(dir, "loose");
  ensurePrivateDir(loose);
  Bun.spawnSync(["chmod", "755", loose]);
  expect(mode(ensurePrivateDir(loose))).toBe(0o700);
  const target = join(dir, "target.txt");
  writeFileSync(target, "keep");
  symlinkSync(target, join(loose, "link.txt"));
  expect(() => writePrivateFile(join(loose, "link.txt"), "x")).toThrow(
    "refusing to write through a link",
  );
  expect(readFileSync(target, "utf8")).toBe("keep");
  symlinkSync(loose, join(dir, "dirlink"));
  expect(() => ensurePrivateDir(join(dir, "dirlink"))).toThrow(
    "not a plain folder",
  );
});

test("JSON reading: missing is undefined, broken names the path", () => {
  expect(readJsonFile(join(dir, "none.json"))).toBeUndefined();
  const broken = join(dir, "broken.json");
  writeFileSync(broken, "{oops");
  expect(() => readJsonFile(broken)).toThrow(broken);
  try {
    readJsonFile(broken);
  } catch (error) {
    expect(String(error)).not.toContain("oops");
    expect((error as Error).cause).toBeUndefined();
  }
  expect(isRecord({})).toBe(true);
  expect(isRecord([])).toBe(false);
  expect(isRecord(null)).toBe(false);
});
