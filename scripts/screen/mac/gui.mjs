// Test-only route: runs a program inside the logged-in GUI session as a temporary launchd job.
// Only for GUI-side clients and fixtures. The screen helper uses the product route.
// Nothing is written to LaunchAgents: the job file lives in a private temp folder and every job is booted out again.
import { execFileSync } from "node:child_process";
import { strict as assert } from "node:assert";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const launchctl = "/bin/launchctl";
export const domain = "gui/" + userInfo().uid;
export const clientScript = fileURLToPath(
  new URL("client.mjs", import.meta.url),
);
const sessions = new Set();
const escape = (text) =>
  String(text).replace(
    /[&<>]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c],
  );
const string = (text) => "<string>" + escape(text) + "</string>";

export function loaded(label) {
  try {
    execFileSync(launchctl, ["print", domain + "/" + label], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

/** Labels of test jobs that are still loaded in the GUI domain, from any run. */
export function leftovers() {
  const out = execFileSync(launchctl, ["print", domain], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return [
    ...new Set(out.match(/org\.numaru\.(?:test-|screen\.)[0-9a-f]+/g) ?? []),
  ];
}

export class GuiSession {
  constructor(openSocket = connect) {
    this.openSocket = openSocket;
    this.pending = new Set();
    this.dir = mkdtempSync(join(tmpdir(), "nmr-gui-"));
    chmodSync(this.dir, 0o700);
    this.labels = [];
    this.sockets = new Set();
    this.closed = false;
    sessions.add(this);
  }

  /** Loads one on-demand job: each connection to its socket starts the program with the socket as stdin and stdout. */
  job(program, args = [], { env = {}, cwd = this.dir } = {}) {
    assert.ok(!this.closed, "GUI session is closed");
    const label = "org.numaru.test-" + randomBytes(6).toString("hex");
    const socket = join(this.dir, this.labels.length + ".sock");
    assert.ok(
      Buffer.byteLength(socket) < 100,
      "socket path too long: " + socket,
    );
    const variables = {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: process.env.HOME ?? this.dir,
      ...env,
    };
    const plist = join(this.dir, label + ".plist");
    writeFileSync(
      plist,
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        "<key>Label</key>" + string(label),
        "<key>ProgramArguments</key><array>" +
          [program, ...args].map(string).join("") +
          "</array>",
        "<key>EnvironmentVariables</key><dict>" +
          Object.entries(variables)
            .map(
              ([key, value]) =>
                "<key>" + escape(key) + "</key>" + string(value),
            )
            .join("") +
          "</dict>",
        "<key>WorkingDirectory</key>" + string(cwd),
        "<key>StandardErrorPath</key>" + string(join(this.dir, label + ".err")),
        "<key>LimitLoadToSessionType</key><string>Aqua</string>",
        "<key>inetdCompatibility</key><dict><key>Wait</key><false/></dict>",
        "<key>Sockets</key><dict><key>Listeners</key><dict><key>SockPathName</key>" +
          string(socket) +
          "<key>SockPathMode</key><integer>384</integer></dict></dict>",
        "</dict></plist>",
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    this.labels.push(label);
    execFileSync(launchctl, ["bootstrap", domain, plist], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    return {
      label,
      socket,
      errors: () => {
        try {
          return readFileSync(join(this.dir, label + ".err"), "utf8");
        } catch {
          return "";
        }
      },
    };
  }

  /** Starts the program in the GUI session and talks to it line by line. */
  lines(program, args = [], options = {}) {
    const job = this.job(program, args, options);
    const socket = this.openSocket(job.socket);
    this.sockets.add(socket);
    socket.on("error", () => {});
    const reader = createInterface({ input: socket })[Symbol.asyncIterator]();
    const nextLine = async (ms) => {
      if (this.closed) throw new Error("GUI session disposed");
      let timer, cancel;
      const interrupted = new Promise((_, reject) => {
        cancel = () => {
          clearTimeout(timer);
          reject(new Error("GUI session disposed"));
        };
        this.pending.add(cancel);
        if (ms !== undefined) {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  "no line within " +
                    ms +
                    " ms; stderr: " +
                    job.errors().slice(-300),
                ),
              ),
            ms,
          );
        }
      });
      try {
        return await Promise.race([reader.next(), interrupted]);
      } finally {
        this.pending.delete(cancel);
        clearTimeout(timer);
      }
    };
    const read = async (ms = 30_000) => {
      const next = await nextLine(ms);
      assert.ok(
        !next.done,
        "unexpected end of output; stderr: " + job.errors().slice(-300),
      );
      return next.value;
    };
    const until = async (pattern, ms) => {
      let line;
      do {
        line = await read(ms);
      } while (!pattern.test(line));
      return line;
    };
    return {
      label: job.label,
      read,
      until,
      write: (text) => void socket.write(text),
      command: (text) => {
        socket.write(text + "\n");
        return until(text === "state" ? /^state/ : /^ok$/);
      },
      /** Closes the program's stdin and returns every line it still prints before it exits. */
      finish: async (input) => {
        socket.end(input);
        const rest = [];
        for (;;) {
          const next = await nextLine();
          if (next.done) break;
          rest.push(next.value);
        }
        return rest;
      },
    };
  }

  /** Runs the program once in the GUI session with the given stdin and returns its whole output. */
  async run(program, args = [], input) {
    return (await this.lines(program, args).finish(input)).join("\n");
  }

  /** Boots every job out, removes the temp folder and proves that no job is left. */
  dispose() {
    if (this.closed) return;
    this.closed = true;
    sessions.delete(this);
    for (const cancel of this.pending) cancel();
    this.pending.clear();
    for (const socket of this.sockets) socket.destroy();
    for (const label of this.labels) {
      try {
        execFileSync(launchctl, ["bootout", domain + "/" + label], {
          stdio: "ignore",
        });
      } catch {
        // already gone, or still stopping: the check below decides
      }
    }
    const pause = new Int32Array(new SharedArrayBuffer(4));
    let left = this.labels.filter(loaded);
    for (let round = 0; left.length > 0 && round < 100; round++) {
      Atomics.wait(pause, 0, 0, 100);
      left = left.filter(loaded);
    }
    rmSync(this.dir, { recursive: true, force: true });
    console.log(
      "launchd test jobs: " +
        this.labels.length +
        " started, " +
        left.length +
        " left",
    );
    assert.deepEqual(left, [], "launchd jobs left behind");
  }
}

function disposeAll() {
  for (const session of [...sessions]) {
    try {
      session.dispose();
    } catch (error) {
      console.error(String(error));
    }
  }
}
process.on("exit", disposeAll);
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(name, () => {
    disposeAll();
    process.exit(130);
  });
}
