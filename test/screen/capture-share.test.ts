import { expect, test } from "bun:test";
import { rig, shot } from "./fake.ts";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { dirname, join } from "node:path";
import { statSync, existsSync, mkdirSync } from "node:fs";
import { Captures, sweep } from "../../src/screen/captures.ts";

test("RPC EOF revokes shares even if session_shutdown never reaches screen", async () => {
  const input = new PassThrough();
  const captures = new Captures(rig().fake.shared.configRoot());
  try {
    const path = captures.share(shot, input);
    expect(existsSync(path)).toBe(true);
    const ended = once(input, "end");
    input.resume();
    input.end();
    await ended;
    expect(existsSync(path)).toBe(false);
    expect(() => captures.share(shot, input)).toThrow();
  } finally {
    captures.close();
    input.destroy();
  }
});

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

test("shutdown removes shared captures while helper release is pending", async () => {
  const a = rig();
  const { path } = JSON.parse(await a.capture());
  expect(existsSync(path)).toBe(true);
  const release = Promise.withResolvers<void>();
  const stop = a.b.stop.bind(a.b);
  a.b.stop = async () => {
    await release.promise;
    return stop();
  };
  const disposing = a.rt.dispose();
  try {
    expect(existsSync(path)).toBe(false);
  } finally {
    release.resolve();
    await disposing;
  }
});
