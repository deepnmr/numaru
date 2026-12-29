// The panel in a real terminal of 160 x 50: its sections, a changed file read in the viewer, the same with a pathspec
// switch in the shell, and nothing without the flag.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, scriptLayer } from "../lib.mjs";

// Types the steps into the program: waits for a text in what it has printed since the last step, then sends the keys.
const driver = `
import fcntl, json, os, pty, select, struct, sys, termios, time
spec = json.load(open(sys.argv[1]))
pid, fd = pty.fork()
if pid == 0:
    os.chdir(spec["cwd"])
    os.execvpe(spec["argv"][0], spec["argv"], spec["env"])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 160, 0, 0))
seen, start, missing = b"", 0, None
def read(seconds):
    global seen
    if select.select([fd], [], [], seconds)[0]:
        try: seen += os.read(fd, 65536)
        except OSError: return False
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
end = time.time() + 5
while time.time() < end and read(0.2): pass
try: os.kill(pid, 9)
except OSError: pass
json.dump({"missing": missing, "text": seen.decode("utf8", "replace")}, open(sys.argv[2], "w"))
`;

export default async function scenario(world) {
  const git = (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b", ...args], { cwd: world.work, stdio: "pipe" });
  git("init", "-q", "-b", "trunk");
  writeFileSync(join(world.work, "seen.txt"), "before\n");
  git("add", ".");
  git("commit", "-qm", "first");
  await world.link();
  world.script([
    { match: "write it", times: 1, toolCalls: [{ name: "write", arguments: { path: "fresh.txt", content: "a new line\n" } }] },
    { onTool: "write", text: "finished" },
  ]);
  mkdirSync(world.agentDir(), { recursive: true, mode: 0o700 });
  writeFileSync(join(world.root, "driver.py"), driver);
  const play = async (args, steps, more = {}) => {
    const spec = join(world.root, "spec.json");
    const out = join(world.root, "out.json");
    const env = world.env({ TERM: "xterm-256color", COLORTERM: "truecolor", ...more });
    writeFileSync(spec, JSON.stringify({ cwd: world.work, env, steps, argv: [world.nmrPath, "--layer", scriptLayer, "--trust-layer", "--approve", "--offline", "--model", "script/main", ...args] }));
    const run = await exec("python3", [join(world.root, "driver.py"), spec, out], { env, timeoutMs: 120_000 });
    equal(run.code, 0, `driver: ${run.stderr.slice(-500)}`);
    const { missing, text } = JSON.parse(readFileSync(out, "utf8"));
    // oxlint-disable-next-line no-control-regex
    const plain = text.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-_])/g, "");
    check(missing === null, `waited for "${missing}": ${plain.replace(/ {3,}/g, "   ").slice(-3000)}`);
    return plain;
  };
  const text = await play(["--side-panel"], [
    ["SESSION", "write it\r"],
    ["finished", "/side-panel-diff\r"],
    ["Show the change of", "\r"],
    ["read-only", "\r"],
    ["TOOLS", "\u0004"],
  ]);
  check(text.includes("work · trunk"), "the place and the branch");
  check(text.includes("?? fresh.txt"), "the changed file");
  check(text.includes("+a new line"), "its change in the viewer");
  check(/SESSION[^\n]*(?:CONTEXT|TOOLS|FILES)/.test(text), "sections stand side by side");
  rmSync(join(world.work, "fresh.txt"));
  writeFileSync(join(world.work, "seen.txt"), "after\n");
  const globbing = await play(["--side-panel"], [
    ["SESSION", "/side-panel-diff\r"],
    ["Show the change of", "\r"],
    ["read-only", "\r"],
    ["+after", "\u0004"],
  ], { GIT_GLOB_PATHSPECS: "1" });
  check(globbing.includes("-before") && globbing.includes("+after"), "a tracked change under GIT_GLOB_PATHSPECS is shown as a change");
  const without = await play([], [["trunk", "write it\r"], ["finished", "\u0004"]]);
  check(!without.includes("SESSION  "), "no panel without the flag");
}
