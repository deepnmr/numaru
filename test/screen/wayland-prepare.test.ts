import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepare as hooks } from "../../src/screen/cli.ts";
import { demand } from "../../src/screen/policy.ts";
import {
  prepare,
  sources,
  type RunHelper,
} from "../../src/screen/platform/linux.ts";
import { actions } from "../../src/screen/schema.ts";
import { rig } from "./fake.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function world() {
  const root = mkdtempSync(join(tmpdir(), "numaru-screen-prepare-"));
  dirs.push(root);
  const helper = join(root, "helper");
  mkdirSync(helper, { mode: 0o755 });
  writeFileSync(join(helper, "main.py"), "", { mode: 0o644 });
  return { root, helper };
}
// The sentences the real helper gives; read from its source so the test follows the file.
const helperText = (file: string) => readFileSync(join(sources, file), "utf8");
const portalHint = /PORTAL = \("([^"]+)"\s+"([^"]+)"\)/.exec(
  helperText("session.py"),
);
const wayland = {
  session: "wayland",
  prepared: false,
  portalRequests: 0,
  message:
    "Wayland screen control works through accessibility (AT-SPI) only. Not available on Wayland: pictures, typing, pointer. No portal request was sent.",
};

test("the user-typed prepare step on Wayland fails with the reason and the limits, after one fixed helper call", async () => {
  const { root, helper } = world();
  const calls: string[][] = [];
  const run: RunHelper = async (file, args) => {
    calls.push([file, ...args]);
    return JSON.stringify(wayland);
  };
  const printed: string[] = [];
  const failure = await prepare(
    root,
    run,
    (line) => printed.push(line),
    helper,
    process.execPath,
  ).catch((error: Error) => error);
  expect(failure).toBeInstanceOf(Error);
  const message = (failure as Error).message;
  expect(message).toStartWith("Not prepared. ");
  for (const part of [
    "Wayland",
    "AT-SPI",
    "Not available",
    "No portal request was sent",
  ])
    expect(message).toContain(part);
  expect(printed).toEqual([]);
  expect(calls).toEqual([
    [process.execPath, "-I", "-B", join(helper, "main.py"), "--prepare"],
  ]);
});

test("on X11 the prepare step succeeds and says that nothing is needed", async () => {
  const { root, helper } = world();
  const printed: string[] = [];
  const run: RunHelper = async () =>
    JSON.stringify({
      session: "x11",
      prepared: true,
      portalRequests: 0,
      message: "This is an X11 session. Nothing needs to be prepared.",
    });
  await prepare(
    root,
    run,
    (line) => printed.push(line),
    helper,
    process.execPath,
  );
  expect(printed).toEqual([
    "This is an X11 session. Nothing needs to be prepared.",
  ]);
});

test("a helper answer that is broken or claims a portal request is refused", async () => {
  const { root, helper } = world();
  const answers = [
    "not json",
    JSON.stringify({ ...wayland, portalRequests: 1 }),
    JSON.stringify({ prepared: true }),
    "null",
  ];
  for (const answer of answers) {
    const failure = await prepare(
      root,
      async () => answer,
      () => {},
      helper,
      process.execPath,
    ).catch((error: Error) => error);
    expect((failure as Error).message).toMatch(/did not answer|invalid answer/);
  }
});

test("prepare is reached only through the user's command: the linux hook exists and the model tool has no such action", () => {
  expect(typeof hooks.linux).toBe("function");
  expect(actions).not.toContain("prepare" as never);
  expect(
    actions.filter((name) => /portal|prepare|grant|permission/i.test(name)),
  ).toEqual([]);
});

test("the helper sources hold no portal call at all, so no request of the model can open a consent window", () => {
  const files = readdirSync(sources).filter((name) => name.endsWith(".py"));
  expect(files).toContain("wayland.py");
  for (const file of files) {
    const source = helperText(file);
    // Bus names and methods a portal request would need.
    for (const needle of [
      "org.freedesktop.portal",
      "xdg-desktop-portal",
      "CreateSession",
      "SelectDevices",
      "SelectSources",
      "restore_token",
      "OpenPipeWireRemote",
    ]) {
      expect(`${file}: ${source.includes(needle)}`).toBe(`${file}: false`);
    }
  }
  expect(helperText("wayland.py")).toContain("portalRequests=0");
});

test("a model call that needs a portal on Wayland gets an error naming the reason and the prepare command, with zero capture requests", async () => {
  expect(portalHint).not.toBeNull();
  const hint = portalHint![1]! + portalHint![2]!;
  expect(hint).toContain("nmr screen prepare");
  const { b, capture, call } = rig();
  b.probe = {
    ...b.probe,
    holder: "Linux wayland",
    rights: [
      {
        name: "wayland",
        state: "granted",
        setting: "Run in the local desktop login that owns the display.",
      },
      { name: "accessibility", state: "granted", setting: "AT-SPI" },
      { name: "recording", state: "denied", setting: hint },
      { name: "input", state: "denied", setting: hint },
    ],
  };
  const refused = await capture();
  expect(refused).toContain("PermissionDenied");
  expect(refused).toContain("No approved Wayland portal session");
  expect(refused).toContain("nmr screen prepare");
  expect(refused).not.toContain("System Settings");
  expect(b.events.filter((op) => op === "capture")).toEqual([]);
  // Accessibility work stays available without any preparation.
  expect(await call("tree", { win: "w" })).toContain('"gen"');
});

test("the permission message keeps the macOS wording for macOS and uses the helper's sentence on Linux", () => {
  const base = {
    local: true,
    display: true,
    lock: "unlocked",
    stopReady: true,
  };
  const rights = [
    { name: "recording", state: "denied", setting: "Screen Recording" },
  ];
  expect(() =>
    demand({ ...base, holder: "Terminal", rights }, "capture"),
  ).toThrow("Enable Screen Recording for Terminal in System Settings");
  expect(() =>
    demand({ ...base, holder: "Linux wayland", rights }, "capture"),
  ).toThrow("PermissionDenied: recording: Screen Recording");
});
