import { expect, test } from "bun:test";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { sources } from "../../src/screen/platform/macos.ts";
import { checkTarget, Permissions } from "../../src/screen/policy.ts";
import { authorizeCapture } from "../../src/screen/platform/launchd.ts";
import { rig } from "./fake.ts";

test("HIGH native AX policy denies sensitive identities before AX access", () => {
  if (process.platform !== "darwin") return;
  const a = rig();
  const binary = join(a.fake.home, "policy");
  const files = readdirSync(sources)
    .filter((f) => f.endsWith(".swift") && f !== "main.swift")
    .map((f) => join(sources, f));
  const main = readFileSync(join(sources, "main.swift"), "utf8");
  const validators = join(a.fake.home, "Validators.swift");
  writePrivateFile(
    validators,
    "import Foundation\n" +
      main.slice(main.indexOf("func exact("), main.indexOf("func process(")),
  );
  execFileSync(
    "/usr/bin/swiftc",
    [
      ...files,
      validators,
      join(import.meta.dirname, "mac-policy/main.swift"),
      "-o",
      binary,
    ],
    { timeout: 100000 },
  );
  const proof = authorizeCapture(
    {
      target: { kind: "window", key: "test" },
      maxPx: 512,
      permit: {
        call: "fixture",
        epoch: 1,
        approved: ["capture"],
        deadlineMs: 30000,
      },
    },
    Buffer.alloc(32, 3),
  );
  expect(
    execFileSync(binary, {
      encoding: "utf8",
      input: JSON.stringify(proof),
    }).trim(),
  ).toBe("policy assertions passed");
}, 120000);
test("HIGH app grants ignore unsigned disk state even at startup", async () => {
  const a = rig();
  const root = a.fake.shared.configRoot();
  a.fake.hasUI = false;
  writePrivateFile(
    join(root, "screen/app-consent.json"),
    JSON.stringify([a.b.app.key]),
  );
  await expect(
    new Permissions(root).allow(
      a.b.app,
      "tree",
      a.context.ui,
      new AbortController().signal,
    ),
  ).rejects.toThrow("ConsentRequired");
});
test("HIGH shared policy denies script, credential and terminal identities regardless of display name", () => {
  for (const id of [
    "dev.warp.Warp-Stable",
    "co.zeit.hyper",
    "com.apple.ScriptEditor2",
    "com.apple.Automator",
    "com.apple.keychainaccess",
    "com.bitwarden.desktop",
    "com.mitchellh.ghostty",
    "net.kovidgoyal.kitty",
    "org.alacritty",
    "com.github.wez.wezterm",
    "org.kde.konsole",
    "xterm",
    "cmd.exe",
  ])
    expect(() =>
      checkTarget({ key: "mac:apple:" + id, name: "Notes" }),
    ).toThrow("PolicyBlocked");
  expect(() =>
    checkTarget({ key: "mac:team:com.example.notes", name: "Notes" }),
  ).not.toThrow();
});
