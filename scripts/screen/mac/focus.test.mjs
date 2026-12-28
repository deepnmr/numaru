import { test } from "node:test";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { GuiSession } from "./gui.mjs";
import { focusGuard } from "./focus.mjs";

const original = '"Editor" ASN:0x0-0x111: (in front)';
const login = '"loginwindow" ASN:0x0-0x1001: (in front)';
const fixture = '"Fixture" ASN:0x0-0x222: (in front)';
const label = "org.numaru.test-012345abcdef";
const manual = () => focusGuard("mac-locked", original);
function play(g, events) {
  for (const event of events) {
    if (event.startsWith('"')) g.observe(event);
    else g[event]();
  }
}
test("one lock cycle, either notification or poll can arrive first", () => {
  for (const events of [
    ["ready", original, login, "lock", login, "unlock", login, original],
    ["ready", "lock", login, original, "unlock"],
  ]) {
    const g = manual();
    play(g, events);
    g.finish(original, true);
  }
});

test("out-of-order, incomplete, repeated or foreign transitions latch the failure", () => {
  for (const events of [
    [login],
    ["lock"],
    ["ready", "ready"],
    ["ready", "unlock"],
    ["ready", "lock", "unlock"],
    ["ready", login, original],
    ["ready", login, "lock", login.replace("1001", "1002")],
    ["ready", login, "lock", original, login],
    ["ready", login, "lock", "unlock", original.replace("111", "112")],
    ["ready", login.replace("loginwindow", "loginwindow2")],
    ["ready", fixture],
    ["ready", "lock", login, "unlock", "unlock"],
  ]) {
    const g = manual();
    let stopped = 0;
    g.onChange(() => stopped++);
    assert.throws(() => play(g, events));
    assert.equal(stopped, 1);
    assert.throws(() => g.finish(original, false));
    assert.throws(() => g.onChange(() => stopped++));
    assert.equal(stopped, 2);
  }
  assert.throws(() => manual().finish(original, true));
  manual().finish(original, false);
  const g = manual();
  play(g, ["ready", login, "lock", "unlock"]);
  assert.throws(() => g.finish(login, true));
});

test("only the two class B scenarios may use their own Fixture ASN", () => {
  for (const name of ["mac-release", "mac-front-type"]) {
    const make = () =>
      focusGuard(
        name,
        original,
        (job, app) => job === label && app === fixture,
      );
    const g = make();
    g.fixture(label);
    g.observe(fixture);
    g.finish(original, true);
    assert.throws(() => g.observe(fixture.replace("222", "333")));
    assert.throws(() => make().observe(fixture));
    const other = make();
    other.fixture(label);
    assert.throws(() => other.observe(fixture.replace("222", "333")));
    assert.throws(() => make().ready());
  }
  for (const name of ["mac-locked", "mac-channel", "mac-real-app"]) {
    assert.throws(() => focusGuard(name, original).fixture(label));
    assert.throws(() => focusGuard(name, original).observe(fixture));
    assert.throws(() => focusGuard(name, original).observe(login));
  }
});

test(
  "foreign focus cancels pending client reads and finish without waiting for EOF",
  { timeout: 2000 },
  async () => {
    const gui = new GuiSession(
      () =>
        new Duplex({
          read() {},
          write(_data, _enc, done) {
            done();
          },
        }),
    );
    gui.job = () => ({ errors: () => "" });
    const g = manual();
    g.onChange(() => gui.dispose());
    try {
      const client = gui.lines("fake");
      const pending = [
        client.read(1_300_000),
        gui.lines("fake").until(/locked/, 600_000),
        gui.lines("fake").finish(),
      ];
      play(g, ["ready", login, "lock"]);
      assert.throws(() => g.observe(fixture));
      assert.equal(gui.pending.size, 0);
      await Promise.all(pending.map((p) => assert.rejects(p, /disposed/)));
      await assert.rejects(client.read(), /disposed/);
    } finally {
      gui.dispose();
    }
  },
);
