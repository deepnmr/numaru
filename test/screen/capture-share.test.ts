import { expect, test } from "bun:test";
import { rig } from "./fake.ts";
import { dirname, join } from "node:path";
import { statSync, existsSync, mkdirSync } from "node:fs";
import { sweep } from "../../src/screen/captures.ts";
test("per-capture permission, private file, shutdown and crash cleanup", async () => {
  const a = rig();
  const data = JSON.parse(await a.capture()) as { path: string; image: string };
  expect(data.image).toContain("Text-only");
  expect(data.path).toContain("/screen/captures/");
  expect(statSync(data.path).mode & 511).toBe(384);
  expect(statSync(dirname(data.path)).mode & 511).toBe(448);
  a.context.ui.confirm = async (title) => !title.startsWith("Share");
  expect(await a.capture()).not.toContain("path");
  const abandoned = join(
    dirname(dirname(data.path)),
    "9999999-00000000-0000-0000-0000-000000000000",
  );
  mkdirSync(abandoned);
  sweep(a.fake.shared.configRoot());
  expect(existsSync(abandoned)).toBe(false);
  await a.rt.dispose();
  expect(existsSync(data.path)).toBe(false);
});
