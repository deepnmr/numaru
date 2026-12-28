import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

// Acknowledge registration before prompting the operator or sending input.
export function focusChannel(input, send) {
  const lines = createInterface({ input });
  const replies = lines[Symbol.asyncIterator]();
  return {
    async notify(event, label, pid) {
      send("focus: " + JSON.stringify({ event, label, pid }));
      assert.equal((await replies.next()).value, "registered " + event);
    },
    close: () => lines.close(),
  };
}

export function ownsFixture(run, domain, label, now, fixturePid) {
  const job = run("/bin/launchctl", ["print", domain + "/" + label], {
    encoding: "utf8",
  });
  const pid = job.match(/^\s*pid = (\d+)\s*$/m)?.[1];
  // An inetd listener can be registered without a PID. The observer verifies
  // the separate Launch Services app using LOCAL_PEERPID before registration.
  if (!pid && fixturePid === undefined) return false;
  if (fixturePid !== undefined && (!Number.isSafeInteger(fixturePid) || fixturePid <= 1)) return false;
  const asn = run(
    "/usr/bin/lsappinfo",
    ["find", "pid=" + (fixturePid ?? pid)],
    {
      encoding: "utf8",
    },
  ).trim();
  // find includes a name suffix on macOS; info prints the name separately.
  const found = /^ASN:(0x[\da-fA-F]+-0x[\da-fA-F]+)(?:-"Fixture")?:$/.exec(asn);
  return !!found && fixture.exec(now)?.[1] === found[1];
}

const login = /^"loginwindow" ASN:0x[\da-fA-F]+-0x[\da-fA-F]+: \(in front\)$/;
const fixture = /^"Fixture" ASN:(0x[\da-fA-F]+-0x[\da-fA-F]+): \(in front\)$/;

// Notifications and polls are independent: loginwindow may arrive first,
// and the original app can reappear before the unlock line reaches us.
export function focusGuard(name, before, ownsFixture) {
  const manual = name === "mac-locked";
  const classB = name === "mac-front-type" || name === "mac-release";
  const reactions = [];
  let phase = "initial";
  let loginApp,
    returned = false,
    label,
    fixturePid,
    fixtureApp,
    failure;

  function abort(error) {
    if (failure) return failure;
    failure = error;
    for (const react of reactions) {
      try {
        react();
      } catch (cause) {
        console.error(String(cause));
      }
    }
    return error;
  }
  function stop(error) {
    throw abort(error);
  }
  function check() {
    if (failure) throw failure;
  }
  function transition(from, to) {
    check();
    if (!manual || phase !== from || (to === "unlocked" && !loginApp))
      stop(new Error("unexpected focus notification: " + to));
    phase = to;
  }
  return {
    onChange(react) {
      if (failure) {
        react();
        throw failure;
      }
      reactions.push(react);
    },
    ready: () => transition("initial", "ready"),
    lock: () => transition("ready", "locked"),
    unlock: () => transition("locked", "unlocked"),
    fixture(job, pid) {
      check();
      if (!classB || label || !/^org\.numaru\.test-[a-f0-9]{12}$/.test(job))
        stop(new Error("unexpected Fixture job"));
      if (
        pid !== undefined &&
        (!Number.isSafeInteger(pid) || pid <= 1 || pid > 2147483647)
      )
        stop(new Error("invalid Fixture pid"));
      fixturePid = pid;
      label = job;
    },
    observe(now) {
      check();
      if (now === before) {
        if (!loginApp) return;
        if (phase === "locked" || phase === "unlocked") {
          returned = true;
          return;
        }
      } else if (
        manual &&
        phase !== "initial" &&
        !returned &&
        login.test(now)
      ) {
        loginApp ??= now;
        if (now === loginApp) return;
      } else if (label && fixture.test(now)) {
        if (!fixtureApp && ownsFixture(label, now, fixturePid))
          fixtureApp = now;
        if (now === fixtureApp) return;
      }
      stop(new Error("frontmost app changed: " + now));
    },
    abort,
    async afterClose(front, clock = performance, pause = delay) {
      const deadline = clock.now() + 2000;
      let now = front();
      if (name !== "mac-release" || failure || !fixtureApp) return now;
      while (now === fixtureApp) {
        const remaining = deadline - clock.now();
        if (remaining <= 0) stop(new Error("Fixture did not return focus"));
        await pause(Math.min(40, remaining));
        now = front();
        if (clock.now() > deadline) stop(new Error("Fixture did not return focus"));
      }
      if (now !== before) stop(new Error("frontmost app changed: " + now));
      return now;
    },
    finish(after, success) {
      check();
      if (after !== before) stop(new Error("frontmost app changed: " + after));
      if (manual && success && phase !== "unlocked")
        stop(new Error("incomplete lock cycle"));
    },
  };
}
