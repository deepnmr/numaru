import { focusChannel } from "./focus.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Socket, connect } from "node:net";
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import {
  macChannel,
  connectMac,
} from "../../../src/screen/platform/launchd.ts";
import { verify } from "../../../src/screen/platform/macos.ts";
import { encode } from "../../../src/screen/wire.ts";

const [name, file, cwd] = process.argv.slice(2);
const check = async () => {};
const signal = AbortSignal.timeout(15000);
const start = () => connectMac(cwd, file, check, () => {});
const raw = () => macChannel(cwd, file, check);
async function channelTests() {
  const original = Socket.prototype.write;
  let corrupt = false;
  Socket.prototype.write = function (chunk, ...args) {
    if (!corrupt && Buffer.isBuffer(chunk) && chunk.length === 32) {
      corrupt = true;
      return original.call(this, Buffer.alloc(32), ...args);
    }
    return original.call(this, chunk, ...args);
  };
  try {
    await assert.rejects(raw(), /authentication failed/);
    assert.ok(corrupt);
  } finally {
    Socket.prototype.write = original;
  }
  console.log("Wrong secret refused");
  const { socket, job, pid, endpoint } = await raw();
  try {
    const stranger = connect(endpoint);
    try {
      await assert.rejects(
        once(stranger, "connect", { signal }),
        /ENOENT|ECONNREFUSED/,
      );
    } finally {
      stranger.destroy();
    }
    console.log("Second client refused");
    const reader = createInterface({ input: socket })[Symbol.asyncIterator]();
    for (const [id, op, args] of [
      [1, "hello", { platform: "darwin", clientBuild: "1" }],
      [2, "probe", {}],
    ]) {
      socket.write(encode(op, args, "death", id, 1500));
      const result = JSON.parse((await reader.next()).value);
      assert.equal(result.ok, true);
      if (op === "probe") {
        assert.equal(result.data.local, true);
        console.log("Probe " + JSON.stringify(result.data));
      }
    }
    console.log(JSON.stringify({ job, pid, owner: process.pid }));
    const heartbeat = setInterval(
      () => socket.write(encode("pulse", { epoch: 1 }, "death", ++seq, 300)),
      100,
    );
    let seq = 2;
    try {
      await once(process.stdin, "end", { signal });
    } finally {
      clearInterval(heartbeat);
    }
  } finally {
    socket.destroy();
  }
}
async function main() {
  await verify(file, check);
  if (name === "mac-channel") return channelTests();
  const b = await start();
  try {
    const req = async (op, args = {}) => {
      const result = await b.request(op, args, new AbortController().signal);
      assert.ok(result.ok, JSON.stringify(result.error));
      return result.data;
    };
    const hello = await req("hello", { clientBuild: "1", platform: "darwin" });
    assert.equal(hello.helperBuild, "swift-1");
    assert.equal(hello.platform, "darwin");
    if (name === "mac-build") return;
    if (name === "mac-wire-stop") {
      const before = performance.now();
      const release = await b.stop("user");
      assert.deepEqual(release, {
        stopped: true,
        released: true,
        remainingKeys: 0,
        remainingButtons: 0,
      });
      assert.ok(performance.now() - before < 1000);
      console.log(
        "Stop and removal ms: " + Math.round(performance.now() - before),
      );
      const greeting = encode(
        "hello",
        { clientBuild: "1", platform: "darwin" },
        "sample",
        1,
        1500,
      );
      for (const input of [
        greeting.replace('"v":1', '"v":2'),
        greeting.replace("{", '{"v":1,'),
        greeting.replace("{", '{"extra":1,'),
        greeting.replace("darwin", "wrong-platform"),
      ]) {
        const { socket, close } = await raw();
        try {
          const response = once(socket, "data", { signal });
          socket.write(input);
          const r = JSON.parse((await response)[0].toString());
          assert.equal(r.ok, false);
          assert.equal(r.error.code, "Protocol");
        } finally {
          await close();
        }
      }
      return;
    }
    const p = await req("probe");
    console.log(
      "preflight (helper started by launchd in the GUI session): " +
        JSON.stringify(p),
    );
    assert.ok(p.holder && p.holder !== "unknown");
    const state = (right) => p.rights.find((r) => r.name === right)?.state;
    if (name === "mac-granted-probe") {
      assert.equal(p.local, true);
      assert.equal(p.lock, "unlocked");
      assert.ok(!p.blockedReason);
      assert.equal(state("accessibility"), "granted");
      assert.equal(state("recording"), "granted");
      return;
    }
    if (name === "mac-holder") {
      assert.equal(p.local, true);
      assert.equal(state("accessibility"), "denied");
      assert.equal(state("recording"), "denied");
      return;
    }
    let missing = false;
    const report = (reason) => {
      missing = true;
      console.log("NOT-VERIFIED: " + reason);
    };
    if (p.blockedReason)
      report(
        "An unlocked local GUI session; the probe says " + p.blockedReason,
      );
    else if (state("accessibility") !== "granted")
      report("Accessibility for " + p.holder + " (" + file + ")");
    else if (
      ["mac-capture", "mac-retina-frame", "mac-release", "mac-locked"].includes(
        name,
      ) &&
      state("recording") !== "granted"
    )
      report("Screen Recording for " + p.holder + " (" + file + ")");
    else {
      const { exercise } = await import("./live.mjs");
      const { GuiSession } = await import("./gui.mjs");
      const gui = new GuiSession();
      const focus = focusChannel(process.stdin, console.log);
      try {
        await exercise(
          name,
          { root: cwd },
          gui,
          b,
          req,
          report,
          start,
          focus.notify,
        );
      } finally {
        focus.close();
        gui.dispose();
      }
    }
    if (missing) process.exitCode = 77;
  } finally {
    await b.close();
  }
}
try {
  console.log(
    "Manager: " +
      execFileSync("/bin/launchctl", ["managername"], {
        encoding: "utf8",
      }).trim(),
  );
  await main();
  console.log("complete");
} catch (error) {
  console.log("failure: " + error.stack);
  process.exitCode = 1;
}
