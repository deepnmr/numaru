import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchers } from "../../src/screen/backend.ts";
import {
  command,
  interpreter,
  launcher,
  sources,
} from "../../src/screen/platform/linux.ts";

const dirs: string[] = [];
const saved = { ...process.env };
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  for (const key of Object.keys(process.env))
    if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});
function world(
  files: Record<string, number> = { "main.py": 0o644, "at.py": 0o644 },
) {
  const root = mkdtempSync(join(tmpdir(), "numaru-screen-linux-"));
  dirs.push(root);
  const helper = join(root, "helper");
  mkdirSync(helper, { mode: 0o755 });
  for (const [name, mode] of Object.entries(files)) {
    writeFileSync(join(helper, name), "");
    chmodSync(join(helper, name), mode);
  }
  return { root, helper };
}
const none = async () => {};

test("the linux launcher is a fixed interpreter with fixed arguments and a private working folder", async () => {
  const { root, helper } = world();
  const launch = await launcher(root, none, helper, process.execPath);
  expect(launch.file).toBe(process.execPath);
  expect(launch.args).toEqual(["-I", "-B", join(helper, "main.py")]);
  expect(launch.cwd).toBe(join(root, "screen"));
  expect(lstatSync(launch.cwd).mode & 0o777).toBe(0o700);
  expect(command()).toEqual({
    file: "/usr/bin/python3",
    args: ["-I", "-B", join(sources, "main.py")],
  });
  expect(interpreter).toBe("/usr/bin/python3");
});

test("only display, bus and seat variables reach the helper", async () => {
  const { root, helper } = world();
  Object.assign(process.env, {
    DISPLAY: ":7",
    WAYLAND_DISPLAY: "wayland-7",
    XDG_RUNTIME_DIR: "/run/user/7",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/7/bus",
    LD_PRELOAD: "/tmp/evil.so",
    PYTHONPATH: "/tmp/evil",
    PYTHONSTARTUP: "/tmp/evil.py",
    GTK_MODULES: "evil",
    GI_TYPELIB_PATH: "/tmp/evil",
    DBUS_SYSTEM_BUS_ADDRESS: "unix:path=/tmp/fake-system-bus",
    PATH: "/tmp/evil:/usr/bin",
  });
  const { env } = await launcher(root, none, helper, process.execPath);
  expect(env.DISPLAY).toBe(":7");
  expect(env.WAYLAND_DISPLAY).toBe("wayland-7");
  expect(env.XDG_RUNTIME_DIR).toBe("/run/user/7");
  expect(env.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/7/bus");
  expect(env.PATH).toBe("/usr/bin:/bin");
  for (const name of [
    "LD_PRELOAD",
    "PYTHONPATH",
    "PYTHONSTARTUP",
    "GTK_MODULES",
    "GI_TYPELIB_PATH",
    "DBUS_SYSTEM_BUS_ADDRESS",
  ])
    expect(name in env).toBe(false);
});

test("a helper file or folder that others can write, or a link, is refused", async () => {
  const loose = world({ "main.py": 0o644, "x11.py": 0o666 });
  await expect(
    launcher(loose.root, none, loose.helper, process.execPath),
  ).rejects.toThrow("Untrusted screen helper");
  const open = world();
  chmodSync(open.helper, 0o777);
  await expect(
    launcher(open.root, none, open.helper, process.execPath),
  ).rejects.toThrow("Untrusted screen helper");
  const linked = world({ "main.py": 0o644 });
  symlinkSync(join(linked.helper, "main.py"), join(linked.helper, "extra.py"));
  await expect(
    launcher(linked.root, none, linked.helper, process.execPath),
  ).rejects.toThrow("Untrusted screen helper");
});

test("an interpreter path that is a link is followed, and a loose target is refused", async () => {
  const { root, helper } = world();
  const real = join(root, "python3.12");
  writeFileSync(real, "");
  chmodSync(real, 0o755);
  symlinkSync(real, join(root, "python3"));
  const launch = await launcher(root, none, helper, join(root, "python3"));
  expect(launch.file).toBe(join(root, "python3"));
  chmodSync(real, 0o777);
  await expect(
    launcher(root, none, helper, join(root, "python3")),
  ).rejects.toThrow("Untrusted screen helper");
});

test("a missing interpreter or helper says what is needed and installs nothing", async () => {
  const { root, helper } = world();
  await expect(
    launcher(root, none, helper, join(root, "no-python")),
  ).rejects.toThrow("needs /usr/bin/python3");
  await expect(
    launcher(root, none, join(root, "absent"), process.execPath),
  ).rejects.toThrow("Nothing is installed for you");
  const empty = world({ "other.py": 0o644 });
  await expect(
    launcher(empty.root, none, empty.helper, process.execPath),
  ).rejects.toThrow("Invalid bundled helper");
});

test("the bundled helper is registered for linux and its sources are complete", () => {
  expect(typeof launchers.linux).toBe("function");
  const files = readdirSync(sources)
    .filter((name) => name.endsWith(".py"))
    .sort();
  expect(files).toEqual([
    "at.py",
    "control.py",
    "identity.py",
    "main.py",
    "protocol.py",
    "session.py",
    "wayland.py",
    "x11.py",
  ]);
  for (const name of files)
    expect(lstatSync(join(sources, name)).mode & 0o022).toBe(0);
  expect(existsSync(join(sources, "main.py"))).toBe(true);
});
