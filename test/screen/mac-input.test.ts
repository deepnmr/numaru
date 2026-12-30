import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { rig } from "./fake.ts";
import { compileHelper } from "./swift.ts";

// Runs parts of the shipped helper on objects in memory. Nothing is posted, captured or brought forward.
test("the macOS helper: wheel direction, what a failed input gives back and says, and what a picture may hold", () => {
  if (process.platform !== "darwin") return;
  const binary = compileHelper(rig().fake.home, "mac-input/main.swift");
  expect(spawnSync(binary, { encoding: "utf8" }).stdout.trim()).toBe(
    "input assertions passed",
  );
}, 120000);
