// The DAP client of the debugging skill against an adapter played by the test: a program of its own that speaks the
// protocol over stdio, with switches for the ways real adapters misbehave.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const client = fileURLToPath(new URL("../../skills/debugging/scripts/dap.mjs", import.meta.url));
const adapter = `
let buffer = Buffer.alloc(0);
let seq = 1;
const quirk = process.env.FAKE_QUIRK ?? "";
const send = (message) => {
  const body = JSON.stringify({ seq: seq++, ...message });
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\\r\\n\\r\\n" + body);
};
const answer = (request, body = {}, success = true) => send({ type: "response", request_seq: request.seq, command: request.command, success, body });
const event = (name, body = {}) => send({ type: "event", event: name, body });
let lines = [];
const handle = (request) => {
  const args = request.arguments ?? {};
  if (quirk === "silent-" + request.command) return;
  switch (request.command) {
    case "initialize": return answer(request, { supportsConfigurationDoneRequest: true, supportsTerminateRequest: true });
    case "launch": event("initialized"); if (quirk !== "late-launch") answer(request, {}, quirk !== "launch-false"); return;
    case "setBreakpoints": lines = args.lines; return answer(request, { breakpoints: args.lines.map((line) => ({ verified: line < 100, line })) });
    case "configurationDone":
      answer(request);
      if (quirk === "late-launch") answer({ seq: 2, command: "launch" });
      if (lines.length) event("stopped", { reason: "breakpoint", threadId: quirk === "thread-zero" ? 0 : 1 });
      return;
    case "threads": return answer(request, { threads: [{ id: 7, name: "main" }] });
    case "stackTrace": return answer(request, { stackFrames: [{ id: 100, name: "add", line: lines[0] ?? 1, column: 3, source: { path: "/w/calc.py" } }, { id: 101, name: "main", line: 9, column: 1, source: { path: "/w/calc.py" } }].slice(0, args.levels) });
    case "scopes": return answer(request, { scopes: [{ name: "Locals", variablesReference: 10, expensive: false }] });
    case "variables": return answer(request, { variables: Array.from({ length: 150 }, (_, i) => ({ name: "v" + i, value: String(i), type: "int", variablesReference: 0 })) });
    case "evaluate": return answer(request, { result: args.expression === "a + b" ? "9" : "?", type: "int", variablesReference: 0 });
    case "continue": process.stdout.cork(); setTimeout(() => process.stdout.uncork(), 20); answer(request); event("output", { category: "stdout", output: "15\\n" }); event("exited", { exitCode: 0 }); return event("terminated");
    case "next": answer(request); return event("stopped", { reason: "step", threadId: 1 });
    case "terminate": case "disconnect": answer(request); if (request.command === "disconnect") setTimeout(() => process.exit(0), 10); return;
    default: return answer(request, {}, false);
  }
};
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\\r\\n\\r\\n");
    if (end < 0) return;
    const length = Number(/Content-Length: (\\d+)/.exec(buffer.subarray(0, end).toString())[1]);
    if (buffer.length < end + 4 + length) return;
    const body = buffer.subarray(end + 4, end + 4 + length).toString();
    buffer = buffer.subarray(end + 4 + length);
    handle(JSON.parse(body));
  }
});
`;

let dir: string;
let repl: ChildProcessWithoutNullStreams | undefined;
let out = "";
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-dap-")));
  writeFileSync(join(dir, "adapter.mjs"), adapter);
  writeFileSync(join(dir, "calc.py"), "print(1)\n");
});
afterEach(() => {
  repl?.kill();
  rmSync(dir, { recursive: true, force: true });
});
function start(env: Record<string, string> = {}) {
  out = "";
  repl = spawn("node", [client], { cwd: dir, env: { ...process.env, ...env } });
  repl.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
}
/** Sends one command and waits until the output holds `until`; answers what came since the command. */
async function say(command: string, until: RegExp): Promise<string> {
  const from = out.length;
  repl!.stdin.write(`${command}\n`);
  for (let at = 0; at < 200; at++) {
    if (until.test(out.slice(from))) return out.slice(from);
    await Bun.sleep(10);
  }
  throw new Error(`no ${until} after ${command}: ${out.slice(from)}`);
}

test("a breakpoint stops the program with one STOP line; tables are bounded and say what they left out", async () => {
  start();
  expect(await say("stack", /ERR:/)).toBe("ERR: no-session no debug session; launch or attach first\n");
  expect(await say("break calc.py:5", /pending/)).toBe("pending calc.py:5\n");
  const launched = await say("launch adapter.mjs calc.py", /STOP:/);
  expect(launched).toContain("launched calc.py with adapter");
  expect(launched).toContain("STOP: stopped reason=breakpoint threadId=1 add at /w/calc.py:5:3");
  expect(await say("stack", /main/)).toBe("#\tframe\tfile\tline\tcolumn\n0\tadd\t/w/calc.py\t5\t3\n1\tmain\t/w/calc.py\t9\t1\n");
  expect(await say("scopes", /Locals/)).toBe("scope\tref\texpensive\nLocals\t10\tno\n");
  const vars = await say("vars 10", /TRUNCATED/);
  expect(vars.split("\n").filter((line) => /^v\d+\t/.test(line))).toHaveLength(100);
  expect(vars).toContain("TRUNCATED: rows dropped=50 bytes dropped=");
  expect(await say("eval a + b", /result/)).toBe("result\ttype\tref\n9\tint\t\n");
  expect(await say("next", /STOP:/)).toContain("STOP: stopped reason=step threadId=1");
  expect(await say("break calc.py:200", /ERR:/)).toContain("ERR: unverified-breakpoint calc.py:200 is set but not verified");
  const ended = await say("continue", /EXIT:/);
  expect(ended).toContain("OUT: 15\n");
  expect(ended).toContain("EXIT: exited code=0");
  expect(await say("next", /ERR:/)).toContain("ERR: terminated the debuggee has ended");
});

test("a wrong call, a missing adapter and a silent one are told apart, and the session lives on after a timeout", async () => {
  start({ DAP_TIMEOUT_MS: "300", FAKE_QUIRK: "silent-stackTrace" });
  expect(await say("break nowhere", /ERR:/)).toContain("ERR: invalid-args break <file>:<line>");
  expect(await say("jump", /ERR:/)).toContain("ERR: invalid-args unknown command jump");
  expect(await say("vars x", /ERR:/)).toContain("ERR: invalid-args vars <ref>");
  expect(await say("launch ./no-such-adapter calc.py", /ERR:/)).toContain("ERR: adapter-failed ./no-such-adapter");
  await say("break calc.py:3", /\n/);
  await say("launch adapter.mjs calc.py", /STOP:/);
  expect(await say("stack", /ERR:/)).toContain("ERR: timeout stackTrace had no answer within 300 ms; the session is still there");
  expect(await say("eval a + b", /result/)).toContain("9\tint");
});

test("the quirks of real adapters: a launch answered with success false, a launch answered last, a stop on thread 0", async () => {
  for (const quirk of ["launch-false", "late-launch", "thread-zero"]) {
    start({ FAKE_QUIRK: quirk });
    await say("break calc.py:4", /pending/);
    const launched = await say("launch adapter.mjs -- calc.py", /STOP:/);
    expect([quirk, launched]).toEqual([quirk, expect.stringContaining(quirk === "thread-zero" ? "threadId=7 add" : "threadId=1 add")]);
    expect(await say("terminate", /terminated/)).toContain("terminated");
    repl!.kill();
  }
});
