// /bug in a real terminal (once by its former name /bug-report): the report is shown, written to a private file only after the choice, and a run that was
// killed is told at the next start and named in the next report. A clean end leaves no marker. Needs the feedback
// feature in src/features.ts.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, scriptLayer } from "../lib.mjs";

// Types the steps into the program, waiting each time for a text it printed since the last step. Ends with SIGKILL.
const driver = `
import fcntl, json, os, pty, select, struct, sys, termios, time
spec = json.load(open(sys.argv[1]))
pid, fd = pty.fork()
if pid == 0:
    os.chdir(spec["cwd"])
    os.execvpe(spec["argv"][0], spec["argv"], spec["env"])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 160, 0, 0))
seen, start, missing, done = b"", 0, None, False
def read(seconds):
    global seen, done
    if select.select([fd], [], [], seconds)[0]:
        try: data = os.read(fd, 65536)
        except OSError: data = b""
        if not data: done = True; return False
        seen += data
    return True
for wait, keys in spec["steps"]:
    end = time.time() + 25
    while wait.encode() not in seen[start:]:
        if time.time() > end or not read(0.2): missing = wait; break
    if missing: break
    end = time.time() + 0.7
    while time.time() < end: read(0.1)
    start = len(seen)
    os.write(fd, keys.encode())
# The engine now and then takes some seconds to end after a turn.
end = time.time() + 15
while time.time() < end and read(0.2): pass
ended = done
try: os.kill(pid, 9)
except OSError: pass
os.close(fd)
os.waitpid(pid, 0)
json.dump({"missing": missing, "ended": ended, "text": seen.decode("utf8", "replace")}, open(sys.argv[2], "w"))
`;

export default async function scenario(world) {
  const git = (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: world.work, stdio: "pipe" });
  git("init", "-q", "-b", "trunk");
  await world.link();
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  writeFileSync(join(world.root, "driver.py"), driver);
  const folder = join(world.agentDir(), "layer-data", "numaru", "feedback");
  const reports = () => (existsSync(folder) ? readdirSync(folder).filter((name) => name.startsWith("report-")).sort() : []);
  const running = () => (existsSync(join(folder, "running")) ? readdirSync(join(folder, "running")) : []);
  const play = async (steps) => {
    const spec = join(world.root, "spec.json");
    const out = join(world.root, "out.json");
    const env = world.env({ TERM: "xterm-256color", COLORTERM: "truecolor" });
    writeFileSync(spec, JSON.stringify({ cwd: world.work, env, steps, argv: [world.nmrPath, "--layer", scriptLayer, "--trust-layer", "--approve", "--offline", "--model", "script/main"] }));
    const run = await exec("python3", [join(world.root, "driver.py"), spec, out], { env, timeoutMs: 120_000 });
    equal(run.code, 0, `driver: ${run.stderr.slice(-500)}`);
    const found = JSON.parse(readFileSync(out, "utf8"));
    // oxlint-disable-next-line no-control-regex
    const plain = found.text.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-_])/g, "");
    check(found.missing === null, `waited for "${found.missing}": ${plain.replace(/ {3,}/g, "   ").slice(-1500)}`);
    return { ...found, plain };
  };

  const key = `sk-ant-api03-${"a1B2c3D4".repeat(6)}`;
  const first = await play([
    ["trunk", `/bug the answer was cut, key ${key}\r`],
    ["Write the report file", "\r"],
    ["The report is in", "\u0004"],
  ]);
  check(first.ended, "Ctrl+D ends the program");
  equal(reports().length, 1, "one report file");
  const report = readFileSync(join(folder, reports()[0]), "utf8");
  check(report.includes("## Description") && report.includes("the answer was cut") && !report.includes(key), report.slice(0, 600));
  equal(statSync(join(folder, reports()[0])).mode & 0o777, 0o600, "a private file");
  equal(running(), [], "a clean end leaves no marker");

  const killed = await play([["trunk", ""]]);
  check(!killed.ended, "the second run is killed");
  equal(running().length, 1, "a killed run leaves its marker");

  const after = await play([
    ["stopped unexpectedly last time", "/bug-report after the crash\r"],
    ["Write the report file", "\r"],
    ["The report is in", "\u0004"],
  ]);
  check(after.ended, "the third run ends cleanly");
  equal(reports().length, 2, "a second report file");
  check(readFileSync(join(folder, reports()[1]), "utf8").includes("ended without a clean stop"), "the killed run is named");
  equal(running(), [], "no marker is left");
}
