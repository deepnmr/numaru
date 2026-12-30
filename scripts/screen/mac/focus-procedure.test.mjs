import assert from "node:assert/strict";
import { test } from "node:test";
import { Duplex, PassThrough } from "node:stream";
import { focusChannel, focusGuard, ownsFixture } from "./focus.mjs";
import { GuiSession } from "./gui.mjs";
import { runClient } from "./scenarios.mjs";
import { exercise } from "./live.mjs";

const original = '"Editor" ASN:0x0-0x111: (in front)';
const login = '"loginwindow" ASN:0x0-0x1001: (in front)';
const fixture = '"Fixture" ASN:0x0-0x624d247: (in front)';
const label = "org.numaru.test-012345abcdef";

// A real parent line reader and client registration channel, with no launchd or desktop.
function harness(name, expectedPid) {
  const input = new PassThrough();
  const socket = new Duplex({
    read() {},
    write(chunk, _, done) {
      input.write(chunk);
      done();
    },
  });
  const send = (line) => socket.push(line + "\n");
  const channel = focusChannel(input, send);
  const gui = new GuiSession(() => socket);
  gui.job = () => ({ errors: () => "" });
  const lookup = (file, args) => {
    if (file === "/bin/launchctl") {
      assert.deepEqual(args, ["print", "gui/42/" + label]);
      return "\tstate = not running\n";
    }
    assert.equal(file, "/usr/bin/lsappinfo");
    assert.deepEqual(args, ["find", "pid=" + expectedPid]);
    return 'ASN:0x0-0x624d247-"Fixture":\n';
  };
  const guard = focusGuard(name, original, (...args) =>
    ownsFixture(lookup, "gui/42", ...args),
  );
  const result = runClient(gui, name, "fake", ".", assert.fail, guard);
  return {
    guard,
    gui,
    channel,
    result,
    async complete(front = () => original) {
      send("complete");
      socket.push(null);
      await result;
      guard.finish(await guard.afterClose(front), true);
    },
    close() {
      channel.close();
      input.destroy();
      gui.dispose();
    },
  };
}

const backend = {
  close: async () => {},
  stop: async () => ({ released: true, remainingKeys: 0, remainingButtons: 0 }),
};
const compile = async () => {};

test(
  "Y39: observer lines through the client, locked probes and unlock",
  { timeout: 2000 },
  async () => {
    const name = "mac-locked";
    const h = harness(name);
    const ops = [];
    const gui = {
      lines: (_, [mode]) => {
        let ready = false;
        return {
          read: async () => {
            if (!ready) {
              ready = true;
              return "ready";
            }
            h.guard.observe(mode === "locked" ? login : original);
            return mode;
          },
        };
      },
    };
    try {
      await exercise(
        name,
        { root: "." },
        gui,
        {
          ...backend,
          request: async (op) => {
            ops.push(op);
            return { error: { code: "Locked" } };
          },
        },
        async () => {
          throw Error("stopped");
        },
        assert.fail,
        assert.fail,
        h.channel.notify,
        { compile },
      );
      assert.deepEqual(ops, ["tree", "capture", "commit"]);
      await h.complete();
    } finally {
      h.close();
    }
  },
);

for (const [id, name, fixturePid] of [
  ["Y34", "mac-front-type", 12397],
  ["Y38", "mac-release", 202],
]) {
  test(
    id + ": foreground procedure through registered Fixture",
    { timeout: 2000 },
    async () => {
      const h = harness(name, fixturePid ?? 101);
      let current = original;
      const bounds = { x: 0, y: 0, w: 460, h: 360 };
      let inserted = "",
        moves = 0;
      const lines = ["ready"];
      const events = ["scrolled 0 -40 230 180", "scrolled -40 0 92 72", "down", "drop 276", "down", "key"];
      const launch = async () => ({
        label,
        fixturePid,
        read: async () => lines.shift(),
        finish: async () => ["bye"],
        command: async () => "state 0 " + inserted,
        until: async (pattern) => {
          let value = events.shift();
          while (value && !pattern.test(value)) value = events.shift();
          assert.match(value, pattern);
          return value;
        },
      });
      class Screen {
        async execute({ action, args }, ctx) {
          const ok = (value) => ({
            content: [{ type: "text", text: JSON.stringify(value) }],
          });
          if (action === "list")
            return ok({
              items: [
                { name: "Target", key: "app:test.numaru.screen", bounds },
              ],
            });
          if (action === "tree")
            return ok({
              gen: 1,
              nodes: ["Entry", "Board"].map((name) => ({
                name,
                ref: name,
                bounds,
              })),
            });
          if (action === "capture")
            return ok({ frame: 1, regions: [{ sx: 1 }] });
          if (action === "type") {
            if (!(await ctx.ui.confirm())) throw Error("ConsentRequired");
            inserted = args.params.text;
          }
          if (action === "scroll" && !args.params.dx && !args.params.dy)
            throw Error("Unsupported");
          if (action === "chord") assert.equal(current, fixture);
          current = fixture;
          h.guard.observe(current);
          moves++;
          if (moves > 3) throw Error("Stopped");
          current = original;
          h.guard.observe(current);
          return ok({ restored: true });
        }
        async dispose() {}
      }
      try {
        await exercise(
          name,
          { root: "." },
          { run: async () => "0 false" },
          backend,
          assert.fail,
          assert.fail,
          async () => backend,
          h.channel.notify,
          { compile, launch, Screen },
        );
        assert.equal(moves, id === "Y34" ? 1 : 5);
        const samples = [current, current, original];
        await h.complete(() => samples.shift());
      } finally {
        h.close();
      }
    },
  );
}

test("only release waits for a verified Fixture and only until the original returns", async () => {
  for (const [name, next, expected] of [
    ["mac-release", fixture, /did not return/],
    ["mac-release", login, /changed/],
    ["mac-release", fixture.replace("247", "248"), /changed/],
    ["mac-front-type", original, /changed/],
  ]) {
    let elapsed = 0;
    const g = focusGuard(name, original, () => true);
    g.fixture(label, 12397);
    g.observe(fixture);
    await assert.rejects(async () => {
      const after = await g.afterClose(() => elapsed ? next : fixture,
        {now: () => elapsed}, async ms => {elapsed += ms;});
      g.finish(after, true);
    }, expected);
    assert.equal(elapsed, name === "mac-front-type" ? 0 : next === fixture ? 2000 : 40);
  }
});

test(
  "foreign focus during 1300s read immediately disposes and rejects",
  { timeout: 2000 },
  async () => {
    const h = harness("mac-locked");
    try {
      await h.channel.notify("ready");
      h.guard.observe(login);
      await h.channel.notify("lock");
      assert.equal(h.gui.pending.size, 1);
      assert.throws(() => h.guard.observe(fixture), /frontmost app changed/);
      assert.equal(h.gui.closed, true);
      assert.equal(h.gui.pending.size, 0);
      await assert.rejects(h.result, /disposed/);
    } finally {
      h.close();
    }
  },
);
