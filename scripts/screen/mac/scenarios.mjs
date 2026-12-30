import { strict as assert } from "node:assert";
import {
  existsSync,
  statSync,
  mkdirSync,
  copyFileSync,
  chmodSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join, isAbsolute, basename } from "node:path";

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { World, scriptLayer } from "../../e2e/lib.mjs";
import {
  build,
  launcher,
  helperName,
  verify,
  sourceHash,
} from "../../../src/screen/platform/macos.ts";
import { GuiSession, domain, clientScript, loaded } from "./gui.mjs";

const classes = {
  A: "no window comes to the front and no synthetic pointer or key events are posted (accessibility API calls only)",
  B: "a window comes to the front, real pointer or key events are posted, or the screen is read",
  manual: "needs an operator: a real lock or separately started workers",
};
/** What each permission-needing scenario does to the screen of the person at this Mac. Seconds are estimates of the visible part. */
export const plan = {
  "mac-granted-probe": {
    cls: "A",
    what: "read the pinned helper permission status only, without opening an app",
  },
  "mac-tree": {
    cls: "A",
    what: "a test window appears behind the other windows and is read",
  },
  "mac-background": {
    cls: "A",
    what: "a test window appears behind the other windows; one button press and one value change go through the accessibility API",
  },
  "mac-menu-wait": {
    cls: "A",
    what: "a test window appears behind the other windows; one menu item of the test app is chosen through the accessibility API",
  },
  "mac-consequence": {
    cls: "A",
    what: "a test window appears behind the other windows; its Delete button is pressed once through the accessibility API",
  },
  "mac-real-app": {
    cls: "A",
    what: "Calculator starts in the background (not activated), one digit button is pressed through the accessibility API, then that instance quits",
  },
  "mac-front-type": {
    cls: "B",
    seconds: 5,
    what: "the test window comes to the front for about 1 second, 6 characters are typed into its text field with real key events, then the previous front app is restored",
  },
  "mac-capture": {
    cls: "B",
    seconds: 5,
    display: true,
    what: "nothing moves and nothing comes to the front; each of the two displays is captured once (the whole screen content is read into memory, checked for size and discarded), then the test window alone is captured",
  },
  "mac-retina-frame": {
    cls: "B",
    seconds: 8,
    what: "the test window comes to the front once; the pointer jumps to its Mark button for one real click and is put back; the window then moves once on its display and once to the second display; only the test window is captured",
  },
  "mac-release": {
    cls: "B",
    seconds: 12,
    what: "the test window comes to the front up to 6 times and may stay in front after the two interrupted actions until it closes; two real scroll events, two pointer drags of about 180 points inside the window and one Shift+Enter key press are posted; only the test window is captured",
  },
  "mac-locked": {
    cls: "manual",
    what: "the operator locks and unlocks the session by hand; nothing is posted or captured",
  },
  "mac-nonlocal": {
    cls: "manual",
    what: "two separately provisioned workers (ssh, no display) answer the probe; nothing is posted or captured",
  },
};

export async function runClient(gui, name, file, dir, missing, guard) {
  guard.onChange(() => gui.dispose());
  const client = gui.lines(process.execPath, [clientScript, name, file, dir]);
  for (;;) {
    const line = await client.read(name === "mac-locked" ? 1_300_000 : 150_000);
    if (line.startsWith("focus: ")) {
      const { event, label, pid } = JSON.parse(line.slice(7));
      if (event === "fixture") guard.fixture(label, pid);
      else {
        assert.ok(["ready", "lock", "unlock"].includes(event));
        guard[event]();
      }
      client.write("registered " + event + "\n");
      continue;
    }
    if (line.startsWith("failure:")) throw Error(line);
    if (line.startsWith("NOT-VERIFIED: ")) missing(line.slice(14));
    else if (line === "complete") {
      await client.finish();
      return;
    } else if (name === "mac-channel" && line.startsWith("{")) {
      const { owner, pid, job } = JSON.parse(line);
      assert.match(job, /^gui\/\d+\/org\.numaru\.screen\.[a-f0-9]{32}$/);
      assert.ok(job.startsWith(domain + "/"));
      const label = job.slice(domain.length + 1);
      assert.ok(loaded(label));
      const info = execFileSync(
        "/bin/ps",
        ["-p", String(owner), "-o", "command="],
        { encoding: "utf8" },
      );
      assert.ok(
        info.includes(clientScript + " mac-channel " + file + " " + dir),
      );
      process.kill(pid, 0);
      const start = performance.now();
      process.kill(owner, "SIGKILL");
      await client.finish();
      // launchd's job disappearance is the completion event; do not boot it out from the test.
      while (loaded(label))
        assert.ok(performance.now() - start < 3000, "helper job still present");
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      const ms = Math.ceil(performance.now() - start);
      assert.ok(ms <= 3000);
      console.log(
        "SIGKILL client " +
          owner +
          ": helper " +
          pid +
          " ESRCH and launchctl print " +
          job +
          " failed in " +
          ms +
          " ms",
      );
      return;
    } else console.log(line);
  }
}
const digest = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** One conversation with the real nmr, started by launchd inside the GUI session with an environment written from scratch. */
async function askInGui(w, gui, prompt) {
  if (!w.nmrPath) await w.link();
  const all = w.env();
  const env = {};
  for (const key of [
    "PATH",
    "HOME",
    "TMPDIR",
    "LANG",
    "USER",
    "LOGNAME",
    "NUMARU_E2E_SCRIPT",
    "NUMARU_E2E_LOG",
  ])
    if (all[key] !== undefined) env[key] = all[key];
  const client = gui.lines(
    w.nmrPath,
    [
      "--layer",
      scriptLayer,
      "--trust-layer",
      "--mode",
      "rpc",
      "--model",
      "script/main",
    ],
    { env, cwd: w.work },
  );
  client.write(JSON.stringify({ type: "prompt", message: prompt }) + "\n");
  const events = [];
  for (;;) {
    const line = await client.read(30_000);
    if (!line.startsWith("{")) continue;
    events.push(JSON.parse(line));
    if (events.at(-1).type === "agent_end") break;
  }
  await client.finish();
  return events;
}

function prepareBuilt(name, dir, file) {
  const cache =
    process.env.NUMARU_EVIDENCE_DIR &&
    join(process.env.NUMARU_EVIDENCE_DIR, "mac-build", sourceHash());
  const cached = cache && join(cache, helperName);
  const suffixes = ["", ".sha256", ".source"];
  return (async () => {
    if (
      name === "mac-build" ||
      !cached ||
      !suffixes.every((s) => existsSync(cached + s))
    ) {
      await build(dir, async () => {});
      if (cached && !existsSync(cached)) {
        mkdirSync(cache, { recursive: true, mode: 448 });
        for (const suffix of [".sha256", ".source", ""])
          copyFileSync(file + suffix, cached + suffix, 1);
      }
    } else {
      for (const suffix of suffixes)
        copyFileSync(cached + suffix, file + suffix, 1);
      chmodSync(file, 448);
    }
    assert.equal(digest(file), readFileSync(file + ".sha256", "utf8"));
    assert.equal(statSync(file).mode & 511, 448);
  })();
}

/** Y27 and Y28: the real nmr, where a local user would run it, names the setting and the holder its own probe reports. */
async function denied(name, w, guard, missing) {
  const tree = name === "mac-ax-denied";
  w.settings({ screen: { enabled: true } });
  mkdirSync(w.agentDir(), { recursive: true });
  writeFileSync(
    join(w.agentDir(), "engine.json"),
    JSON.stringify({
      permissions: {
        default: "allow",
        rules: [{ tool: "bash", match: "*", action: "allow" }],
      },
    }),
  );
  const second = tree
    ? { action: "tree", args: { win: "not-inspected" } }
    : {
        action: "capture",
        args: { target: { kind: "display", key: "not-captured" } },
      };
  w.script([
    {
      match: "check access",
      times: 1,
      toolCalls: [
        { name: "screen", arguments: { action: "status", args: {} } },
      ],
    },
    {
      onTool: "screen",
      times: 1,
      toolCalls: [{ name: "screen", arguments: second }],
    },
  ]);
  const gui = new GuiSession();
  guard.onChange(() => gui.dispose());
  try {
    const events = await askInGui(w, gui, "check access");
    const replies = events
      .filter((e) => e.type === "tool_execution_end" && e.toolName === "screen")
      .map((e) => (e.result?.content ?? []).map((p) => p.text ?? "").join(""));
    assert.equal(replies.length, 2, JSON.stringify(replies));
    const [status, reply] = replies;
    console.log("nmr started by launchd in the GUI session: " + status);
    assert.ok(!status.includes("RemoteSession"), status);
    const probe = JSON.parse(status.slice(status.indexOf("{")));
    const right = probe.rights.find(
      (r) => r.name === (tree ? "accessibility" : "recording"),
    );
    assert.ok(right && probe.holder && probe.holder !== "unknown", status);
    if (right.state !== "denied")
      return missing(
        right.setting +
          " is not denied for " +
          probe.holder +
          " in this session, so the refusal cannot be observed",
      );
    assert.equal(probe.lock, "unlocked");
    assert.ok(
      reply.includes("PermissionDenied") &&
        reply.includes(
          "Enable " + right.setting + " for " + probe.holder + " in",
        ),
      reply,
    );
    assert.ok(!JSON.stringify(events).includes("png64"));
  } finally {
    gui.dispose();
  }
}

export async function scenario(name, missing, guard) {
  const w = new World(name);
  const root = join(w.home, ".numaru"),
    dir = join(root, "screen");
  mkdirSync(dir, { recursive: true, mode: 448 });
  const info = plan[name];
  const pin = process.env.NUMARU_SCREEN_MAC_HELPER;
  const file = info ? pin : join(dir, helperName);
  let gui;
  try {
    if (name === "mac-missing-build-tools") {
      let calls = 0;
      await assert.rejects(
        launcher(
          root,
          async () => {
            calls++;
          },
          join(dir, "absent"),
          [],
        ),
        /signed screen helper or install Command Line Tools/,
      );
      assert.equal(calls, 0);
      assert.ok(!existsSync(file));
      return;
    }
    if (!info) {
      assert.ok(
        [
          "mac-build",
          "mac-channel",
          "mac-holder",
          "mac-wire-stop",
          "mac-ax-denied",
          "mac-record-denied",
        ].includes(name),
        "unknown scenario",
      );
      if (pin) await verify(pin, async () => {});
      if (!pin || name === "mac-build") {
        await prepareBuilt(name, dir, file);
        if (pin) assert.equal(digest(file), digest(pin));
      } else if (name.endsWith("-denied")) {
        // Real nmr only loads the installed pathname; install identical bytes in the isolated world.
        for (const suffix of ["", ".source", ".sha256"])
          copyFileSync(pin + suffix, file + suffix, 1);
        assert.equal(digest(file), digest(pin));
      }
      if (name === "mac-ax-denied" || name === "mac-record-denied")
        return await denied(name, w, guard, missing);
      if (name === "mac-build")
        assert.ok(
          execFileSync("/usr/bin/file", [file], { encoding: "utf8" }).includes(
            process.arch === "x64" ? "x86_64" : process.arch,
          ),
        );
      gui = new GuiSession();
      return await runClient(gui, name, pin ?? file, dir, missing, guard);
    }

    // Permission-needing scenarios: one already built helper, never rebuilt, started by launchd in the GUI session.
    console.log(
      name + " is class " + info.cls + ": " + classes[info.cls] + ".",
    );
    console.log("On screen: " + info.what + ".");
    if (
      info.cls === "B" &&
      process.env.NUMARU_SCREEN_MAC_ALLOW_FOREGROUND !== "1"
    )
      return missing(
        "class B needs NUMARU_SCREEN_MAC_ALLOW_FOREGROUND=1; about " +
          info.seconds +
          " s on screen: " +
          info.what,
      );
    if (
      info.display &&
      process.env.NUMARU_SCREEN_MAC_ALLOW_DISPLAY_CAPTURE !== "1"
    )
      return missing(
        "reading whole displays needs NUMARU_SCREEN_MAC_ALLOW_DISPLAY_CAPTURE=1",
      );
    if (name === "mac-locked" && process.env.NUMARU_SCREEN_LOCK_TEST !== "1")
      return missing(
        "A manual lock and unlock by the operator (NUMARU_SCREEN_LOCK_TEST=1)",
      );
    if (
      !file ||
      !isAbsolute(file) ||
      basename(file) !== helperName ||
      !existsSync(file)
    )
      return missing(
        "Set NUMARU_SCREEN_MAC_HELPER to one existing absolute " +
          helperName +
          " path. These tests never rebuild it.",
      );
    for (const suffix of [".sha256", ".source"])
      if (!existsSync(file + suffix))
        return missing("Missing build metadata: " + file + suffix);
    await verify(file, async () => {});
    console.log("fixed helper: " + file + " sha256=" + digest(file));
    if (name === "mac-nonlocal") {
      if (!process.env.NUMARU_SCREEN_HEADLESS_PROBE)
        return missing("Separate SSH and no-display workers are required");
      const { nonlocal } = await import("./live.mjs");
      return await nonlocal(file, missing);
    }
    gui = new GuiSession();
    return await runClient(gui, name, file, dir, missing, guard);
  } finally {
    gui?.dispose();
    w.cleanup();
  }
}
