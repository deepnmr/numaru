import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dir;
const dir = mkdtempSync(join(tmpdir(), "numaru-stall-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const outcome = (mode: string) => {
  const done = spawnSync("node", [join(here, "stall.mjs"), join(here, "child.mjs"), mode, join(dir, "calls")], { encoding: "utf8", timeout: 20_000 });
  return JSON.parse(done.stdout || JSON.stringify(done.stderr)) as unknown;
};

test("a helper that answered while numaru was busy is not taken for dead", () => {
  expect(outcome("answers")).toEqual({ alive: true, stopped: true });
});

test("a helper that does not answer a pulse still is", () => {
  expect(outcome("silent")).toEqual({ alive: false, stopped: false });
});
