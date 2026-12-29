// Run by stall.test.ts in node: blocks this process while a pulse is under way, then says what became of the helper.
import { spawn } from "node:child_process";
import { streamBackend } from "../../src/screen/transport.ts";

const [helper, mode] = process.argv.slice(2);
const child = spawn(process.execPath, [helper, process.argv[4]], { stdio: ["pipe", "pipe", "inherit"] });
const faults = [];
let pulsed;
const firstPulse = new Promise((done) => {
  pulsed = done;
});
const write = child.stdin.write.bind(child.stdin);
child.stdin.write = (line, ...rest) => {
  const pulse = String(line).includes('"op":"pulse"');
  if (pulse) pulsed();
  return pulse && mode === "silent" ? true : write(line, ...rest);
};
const ended = new Promise((done) => child.once("exit", done));
const backend = streamBackend(
  child.stdin,
  child.stdout,
  async () => {
    child.stdin.end();
    await ended;
  },
  () => child.kill("SIGTERM"),
  (released) => faults.push(released),
  () => {},
);
const { signal } = new AbortController();
await backend.request("hello", { platform: process.platform, clientBuild: "1" }, signal);
await firstPulse;
// The pulse is on its way, the answer comes while nothing here can read it. The limit of a pulse is 300 ms.
await new Promise((done) => setImmediate(done));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
await new Promise((done) => setTimeout(done, 450));
const alive = faults.length === 0;
const release = alive ? await backend.stop("close") : undefined;
console.log(JSON.stringify({ alive, stopped: release?.stopped ?? false }));
child.kill();
