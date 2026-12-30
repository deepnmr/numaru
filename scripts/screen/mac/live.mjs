import { promisify } from "node:util";
import { execFileSync, execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { Runtime } from "../../../src/screen/runtime.ts";
import { guard } from "../../../src/guard/index.ts";
import { createFake, text } from "../../../test/support/fake-api.ts";
import { transport } from "../../../src/screen/transport.ts";
import { ownsFixture } from "./focus.mjs";
import { domain } from "./gui.mjs";
const swift = (source, file) =>
  promisify(execFile)(
    "/usr/bin/swiftc",
    [fileURLToPath(new URL(source, import.meta.url)), "-o", file],
    { timeout: 120000 },
  );
async function fixture(w, gui, observer) {
  const bundle = join(w.root, "Fixture.app"),
    contents = join(bundle, "Contents"),
    bin = join(contents, "MacOS", "Fixture");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  writeFileSync(
    join(contents, "Info.plist"),
    '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Fixture</string><key>CFBundleName</key><string>Fixture</string><key>CFBundleIdentifier</key><string>test.numaru.screen</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>',
  );
  await swift("Window.swift", bin);
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", bundle]);
  const proc = gui.lines(observer, ["fixture", bundle]);
  const identity = await proc.read();
  const match = /^fixture pid=(\d+) bundle=test\.numaru\.screen$/.exec(
    identity,
  );
  assert.ok(match, identity);
  proc.fixturePid = Number(match[1]);
  assert.ok(Number.isSafeInteger(proc.fixturePid) && proc.fixturePid > 1);
  console.log(identity + " job=" + proc.label);
  const status = await proc.read();
  console.log(status);
  assert.equal(status, "fixture: launchDate=true visible=2");
  return proc;
}
export async function nonlocal(file, missing) {
  // Each worker is explicitly provisioned by the operator in a separate login and executes the same v1 helper.
  for (const [name, reason] of [
    ["NUMARU_SCREEN_SSH_PROBE", "RemoteSession"],
    ["NUMARU_SCREEN_HEADLESS_PROBE", "NoDisplay"],
  ]) {
    const path = process.env[name];
    if (!path) return missing(name + " must name a dedicated worker launcher");
    const b = transport(
      { file: path, args: [file], cwd: process.cwd(), env: process.env },
      () => {},
    );
    try {
      const signal = new AbortController().signal;
      assert.ok(
        (
          await b.request(
            "hello",
            { platform: "darwin", clientBuild: "1" },
            signal,
          )
        ).ok,
      );
      const state = await b.request("probe", {}, signal);
      assert.equal(state.data?.blockedReason, reason);
      for (const [op, args] of [
        ["tree", { win: "test", maxNodes: 1 }],
        [
          "capture",
          { target: { kind: "display", key: "1" }, maxPx: 1, permit },
        ],
        ["commit", { ticket: "test", permit }],
      ]) {
        const r = await b.request(op, args, signal);
        assert.equal(r.error?.code, reason);
        assert.equal(r.error?.effect, "none");
      }
    } finally {
      await b.close();
    }
  }
}
const permit = {
  approved: ["capture"],
  epoch: 1,
  deadlineMs: 10000,
  call: "test",
};
export async function exercise(
  name,
  w,
  gui,
  b,
  req,
  missing,
  start,
  notify,
  {
    compile = swift,
    launch = fixture,
    Screen = Runtime,
  } = {},
) {
  const observer = join(w.root, "Observer");
  await compile("Observer.swift", observer);
  const signal = new AbortController().signal;
  if (name === "mac-locked") {
    const lock = gui.lines(observer, ["locked"]);
    assert.equal(await lock.read(), "ready");
    await notify("ready");
    console.log("Lock the session now (waiting up to 10 minutes).");
    assert.equal(await lock.read(600_000), "locked");
    await notify("lock");
    const unlock = gui.lines(observer, ["unlocked"]);
    assert.equal(await unlock.read(), "ready");
    for (const [op, args] of [
      ["tree", { win: "test", maxNodes: 1 }],
      ["capture", { target: { kind: "display", key: "1" }, maxPx: 1, permit }],
      ["commit", { ticket: "test", permit }],
    ]) {
      const r = await b.request(op, args, signal);
      assert.equal(r.error?.code, "Locked");
    }
    assert.ok((await b.stop("user")).released);
    assert.equal(await unlock.read(600_000), "unlocked");
    await notify("unlock");
    await assert.rejects(req("probe"));
    return;
  }
  const real = name === "mac-real-app";
  const proc = real
    ? gui.lines(observer, ["calculator"])
    : await launch(w, gui, observer);
  let first = await proc.read();
  if (!real && first.startsWith("fixture: ")) {
    console.log(first);
    first = await proc.read();
  }
  if (first === "occupied")
    return missing("Calculator must not already be open");
  assert.equal(first, "ready");
  if (name === "mac-tree") {
    const find = execFileSync("/usr/bin/lsappinfo", ["find", "pid=" + proc.fixturePid], {encoding: "utf8"});
    console.log("fixture lookup", JSON.stringify(find));
    const info = execFileSync("/usr/bin/lsappinfo", ["info", "-only", "name", find.trim()], {encoding: "utf8"}).trim().split("\n")[0].trimEnd();
    console.log("fixture info", JSON.stringify(info));
    const inspect = (file, args, opts) => {
      const output = execFileSync(file, args, opts);
      console.log("lookup", file, JSON.stringify(file.endsWith("launchctl") ? output.split("\n").filter(line => /pid|state =/.test(line)) : output));
      return output;
    };
    const check = now => ownsFixture(inspect, domain, proc.label, now, proc.fixturePid);
    const candidate = info + " (in front)";
    const match = check(candidate);
    const other = check(candidate.replace('"Fixture"', '"Other"'));
    const different = check(candidate.replace("0x", "0x1"));
    console.log("ownership", { match, other, different });
    assert.deepEqual([match, other, different], [true, false, false]);
    console.log("observer state", JSON.stringify(await gui.run(observer, ["state"])));
    assert.equal(await proc.command("state"), "state 0 ");
  }
  if (name === "mac-front-type" || name === "mac-release")
    await notify("fixture", proc.label, proc.fixturePid);
  const fake = createFake(guard);
  fake.hasUI = true;
  fake.answers.select = () => "this session only";
  const c = { ...fake.context(), toolCallId: "native", update: () => {} };
  // Whole-display pictures are only measured here: they are never written to a file.
  c.ui.confirm = async (title, message) =>
    !(title.startsWith("Share") && message.startsWith("Display"));
  const counts = {};
  await b.close();
  let active = await start();
  const trace = [];
  const backend = {
    ...active,
    request: async (op, args, s) => {
      counts[op] = (counts[op] ?? 0) + 1;
      const reply = await active.request(op, args, s);
      trace.push(reply.ok ? op : op + "!" + reply.error.code);
      return reply;
    },
  };
  let rt = new Screen(fake.shared, async () => backend);
  const call = async (action, args = {}) => {
    const r = await rt.execute({ action, args }, c);
    if (r.isError) throw Error(text(r));
    return JSON.parse(text(r));
  };
  const steps = async () => {
    const apps = await call("list", { kind: "apps" });
    const app = apps.items.find((i) =>
      i.key.endsWith(real ? ":com.apple.calculator" : ":test.numaru.screen"),
    );
    assert.ok(app, "verified app not listed");
    // A freshly started app publishes its window a moment after it reports ready.
    let windows = [];
    for (let round = 0; round < 50 && windows.length === 0; round++) {
      windows = (await call("list", { kind: "windows", app: app.key })).items;
      if (windows.length === 0) await delay(200);
    }
    const target = real
      ? windows[0]
      : windows.find((item) => item.name === "Target");
    assert.ok(
      target,
      `verified app found, matching windows: ${windows.length}`,
    );
    if (real) assert.equal(windows.length, 1);
    const win = target.key;
    const tree = () => call("tree", { win });
    let t = await tree();
    const get = (name) => {
      const result = t.nodes.find((n) => n.name === name);
      assert.ok(result, name);
      return result;
    };
    const act = (action, n, params = {}, route = "background") =>
      call(action, { win, gen: t.gen, ref: n.ref, params, route });
    const state = () => proc.command("state");
    const mark = () => act("press", get("Mark"));
    if (real) {
      const numbers = t.nodes.filter(
        (n) => n.role === "AXButton" && /^[1-9]$/.test(n.name),
      );
      assert.ok(
        numbers.length,
        "no digit buttons; buttons: " +
          JSON.stringify(
            t.nodes
              .filter((n) => n.role === "AXButton")
              .map((n) => n.name)
              .slice(0, 40),
          ),
      );
      const values = (t) =>
        t.nodes
          .filter((n) => ["AXStaticText", "AXTextField"].includes(n.role))
          .map((n) => n.value || n.name)
          .join(" ");
      const old = values(t);
      const n = numbers.find((n) => !old.endsWith(n.name)) ?? numbers[0];
      const receipt = await act("press", n);
      assert.equal(receipt.focusChanges, 0);
      const display = values(await tree());
      assert.notEqual(display, old);
      assert.ok(display.includes(n.name));
      assert.equal(counts.commit, 1);
      return;
    }
    if (name === "mac-tree") {
      assert.equal(new Set(windows.map((i) => i.key)).size, 2);
      assert.ok(windows.some((i) => i.name === "Occluder"));
      assert.equal(get("Mark").role, "AXButton");
      assert.equal(t.focused, get("Entry").ref);
      await tree();
      await assert.rejects(mark(), /StaleRef/);
      return;
    }
    if (name === "mac-background") {
      assert.equal((await mark()).focusChanges, 0);
      assert.equal(
        (await act("set", get("Entry"), { text: "edit" })).focusChanges,
        0,
      );
      assert.equal(await state(), "state 1 edit");
      await assert.rejects(act("press", get("Silent")), /Unconfirmed/);
      assert.equal(await state(), "state 1 edit");
      return;
    }
    if (name === "mac-menu-wait") {
      const menu = await call("menus", { win });
      const select = (m) =>
        call("menu", {
          win,
          gen: menu.gen,
          ref: m.ref,
          params: { path: m.path },
        });
      const dup = menu.items.filter((m) => m.path.at(-1) === "Duplicate");
      assert.equal(dup.length, 2);
      await assert.rejects(select(dup[0]), /Ambiguous/);
      await select(menu.items.find((m) => m.path.at(-1) === "Mark via menu"));
      assert.match(await state(), /^state 1/);
      const observed = (await tree()).nodes.find(
        (n) => n.value === "Marked 1" || n.name === "Marked 1",
      );
      assert.ok(observed);
      assert.ok(
        (
          await call("wait", {
            win,
            role: observed.role,
            name: observed.name,
            state: "present",
            timeoutMs: 5000,
          })
        ).ref,
      );
      assert.ok(!counts.capture);
      return;
    }
    if (name === "mac-front-type" || name === "mac-consequence") {
      const front = name === "mac-front-type";
      const doIt = () =>
        front
          ? act("type", get("Entry"), { text: "insert" }, "foreground")
          : act("press", get("Delete"));
      let answers = 0;
      c.ui.confirm = async () => ++answers === 2;
      await assert.rejects(doIt(), /ConsentRequired/);
      assert.equal(await state(), "state 0 ");
      assert.ok((await doIt()).restored);
      assert.equal(await state(), front ? "state 0 insert" : "state 1 ");
      if (front) {
        await assert.rejects(doIt(), /ConsentRequired/);
        assert.equal(answers, 3);
      } else {
        c.ui.confirm = async () => {
          await proc.command("replace");
          return true;
        };
        await assert.rejects(doIt(), /StaleRef/);
        assert.equal(await state(), "state 1 ");
      }
      return;
    }
    const displays = (await call("list", { kind: "displays" })).items;
    const capture = async (maxPx = 800, extra = {}) =>
      call("capture", {
        target: { kind: "window", key: win },
        maxPx,
        ...extra,
      });
    const at = (n, f, dx = 0.5, dy = 0.5) => ({
      frame: f.frame,
      x: Math.floor(
        (n.bounds.x - target.bounds.x + dx * n.bounds.w) * f.regions[0].sx,
      ),
      y: Math.floor(
        (n.bounds.y - target.bounds.y + dy * n.bounds.h) * f.regions[0].sy,
      ),
    });
    if (name === "mac-capture") {
      if (new Set(displays.map((d) => d.scale)).size < 2)
        return missing("Two displays with different pixel scales");
      for (const d of displays.slice(0, 2)) {
        const f = await capture(4096, {
          target: { kind: "display", key: d.key },
        });
        const scale = Math.min(
          d.scale,
          4096 / Math.max(d.bounds.w, d.bounds.h),
        );
        assert.equal(f.width, Math.round(d.bounds.w * scale));
        assert.equal(f.height, Math.round(d.bounds.h * scale));
      }
      await proc.command("cover");
      const f = await capture(300);
      assert.equal(f.width, 300);
      assert.equal(
        f.height,
        Math.round((300 * target.bounds.h) / target.bounds.w),
      );
      assert.equal(
        await gui.run(observer, ["pixels"], readFileSync(f.path)),
        "clean",
      );
      const crop = await capture(300, { crop: { x: 0, y: 0, w: 64, h: 64 } });
      assert.equal(crop.width, 64);
      assert.equal(crop.height, 64);
      assert.equal(crop.regions[0].sx, f.regions[0].sx);
      return;
    }
    if (name === "mac-retina-frame") {
      if (displays.length < 2) return missing("Two displays");
      const n = get("Mark"),
        click = (p) => act("click", n, { point: p }, "foreground");
      const first = await capture(230);
      assert.equal(first.width, 230);
      await click(at(n, first));
      assert.match(await state(), /^state 1/);
      for (const event of ["new", "move", "other"]) {
        const f = await capture(230);
        if (event === "new") await capture(230);
        else await proc.command(event);
        await assert.rejects(click(at(n, f)), /StaleFrame/);
        assert.match(await state(), /^state 1/);
      }
      return;
    }
    assert.equal(name, "mac-release");
    const board = get("Board");
    // Refused before the window comes forward, so it posts nothing.
    await assert.rejects(
      act("scroll", board, { dx: 0, dy: 0 }, "foreground"),
      /Unsupported/,
    );
    const scrolled = async (params) => {
      await act("scroll", board, params, "foreground");
      const line = await proc.until(/^scrolled /);
      return line.split(" ").slice(1).map(Number);
    };
    const near = (a, b) => assert.ok(Math.abs(a - b) < 3, `${a} is not ${b}`);
    // The view gets the system's signs: down is a negative y, right a negative x.
    const down = await scrolled({ dx: 0, dy: 40 });
    assert.equal(down[0], 0);
    assert.ok(down[1] < 0, "dy 40 did not go down: " + down);
    near(down[2], board.bounds.w / 2);
    const right = await scrolled({
      dx: 40,
      dy: 0,
      point: at(board, await capture(), 0.2, 0.8),
    });
    assert.ok(right[0] < 0, "dx 40 did not go right: " + right);
    assert.equal(right[1], 0);
    near(right[2], board.bounds.w * 0.2);
    // The board counts from its lower edge.
    near(right[3], board.bounds.h * 0.2);
    const drag = async () => {
      const f = await capture();
      const from = at(board, f, 0.2, 0.8),
        to = at(board, f, 0.6, 0.8);
      return act("drag", board, { from, to }, "foreground");
    };
    await drag();
    const drop = await proc.until(/^drop /);
    assert.ok(Math.abs(Number(drop.split(" ")[1]) - board.bounds.w * 0.6) < 3);
    for (const kind of ["drag", "key"]) {
      if (kind === "key") {
        const other = await start();
        await rt.dispose();
        active = other;
        rt = new Screen(fake.shared, async () => other);
        const list = await call("list", { kind: "windows", app: app.key });
        const newWin = list.items.find((i) => i.name === "Target").key;
        t = await call("tree", { win: newWin });
        target.key = newWin;
      }
      const op =
        kind === "drag"
          ? drag()
          : call("chord", {
              win: target.key,
              gen: t.gen,
              ref: get("Entry").ref,
              route: "foreground",
              params: { keys: ["shift", "enter"] },
            });
      const interrupted = op.catch((e) => e);
      await proc.until(kind === "drag" ? /^down/ : /^key/);
      const started = performance.now();
      const stopped = await active.stop("user");
      assert.ok(stopped.released);
      assert.equal(stopped.remainingKeys + stopped.remainingButtons, 0);
      await interrupted;
      assert.equal((await gui.run(observer, ["state"])).trim(), "0 false");
      assert.ok(performance.now() - started < 1000);
    }
  };
  let failure;
  try {
    await steps();
  } catch (error) {
    failure = error;
  }
  await rt.dispose();
  fake.dispose();
  const last = await proc.finish();
  console.log("helper requests: " + trace.join(" "));
  console.log("test app ended: " + last.join(", "));
  if (failure !== undefined) throw failure;
  if (real) {
    assert.ok(last.includes("changes 0"), "an app was activated meanwhile");
    assert.equal(last.at(-1), "bye 0");
  } else assert.equal(last.at(-1), "bye");
}
