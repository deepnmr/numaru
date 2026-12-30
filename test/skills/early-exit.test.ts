// A helper program that ends before it has read its input. The write to it fails then (EPIPE), and that has to become an
// answer of the script: an error nobody listens to would end the whole script instead.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const skills = fileURLToPath(new URL("../../skills/", import.meta.url));
const from = (path: string) => JSON.stringify(join(skills, path));
/** More than a pipe holds, so the write is still under way when the program ends, every time. */
const long = `"https://example.com/?" + "x".repeat(4_000_000)`;

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-early-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function program(name: string, text: string) {
  const file = join(dir, name);
  writeFileSync(file, text);
  chmodSync(file, 0o755);
  return file;
}
function node(source: string, env: Record<string, string> = {}) {
  const done = spawnSync("node", [program("run.mjs", source)], { encoding: "utf8", cwd: dir, env: { ...process.env, NUMARU_HOME: join(dir, "home"), ...env }, timeout: 30_000 });
  expect([done.status, done.stderr]).toEqual([0, ""]);
  return JSON.parse(done.stdout) as unknown;
}

test("a Python that ends at once is an error in the answer, with its last line, and the chain can go on", () => {
  const python = program("python", "#!/bin/sh\necho 'no such module' >&2\nexit 1\n");
  const value = node(
    `import { get } from ${from("ultimate-browsing/scripts/transport.mjs")};
    console.log(JSON.stringify(await get("curl_cffi", { url: ${long} })));`,
    { NUMARU_UB_PYTHON: python },
  );
  expect(value).toEqual({ error: "impersonate.py gave no answer: no such module" });
});

test("a browser step that ends at once is one failed attempt of the trace", () => {
  const value = node(`
    import childProcess from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    const { spawn } = childProcess;
    childProcess.spawn = (_command, _args, options) => spawn("/bin/sh", ["-c", "echo 'broken install' >&2; exit 7"], options);
    syncBuiltinESMExports();
    const { chrome } = await import(${from("ultimate-browsing/scripts/fetch.mjs")});
    const { attempt } = await chrome(${long}, { executor: "playwright_real_chrome" });
    console.log(JSON.stringify({ verdict: attempt.verdict, error: attempt.error }));`);
  expect(value).toEqual({ verdict: "unknown", error: "broken install\n" });
});

/** Commands for the DAP client, one after the other, and all it printed until it ended by itself. */
function dap(commands: string[]) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn("node", [join(skills, "debugging/scripts/dap.mjs")], { cwd: dir, env: { ...process.env, DAP_TIMEOUT_MS: "4000" } });
    let [out, err] = ["", ""];
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(`${commands.join("\n")}\n`);
  });
}

test("a debug adapter that no longer reads ends the session as terminated, at once", async () => {
  // It answers the first request with its input closed already, and stays: only the failed write tells that it is lost.
  const body = JSON.stringify({ seq: 1, type: "response", request_seq: 1, command: "initialize", success: true, body: {} });
  const answer = `Content-Length: ${body.length}\\r\\n\\r\\n${body}`;
  program("deaf", `#!/bin/sh\nexec 0<&-\nprintf '${answer}'\necho $$ > deaf.pid\nexec sleep 20\n`);
  program("gone", "#!/bin/sh\nexit 0\n");
  // It answers the first request and ends: launch is refused while the client still waits for an event.
  program("half", `#!/bin/sh\nhead -c 20 > /dev/null\nprintf '${answer}'\n`);
  for (const adapter of ["./deaf", "./gone", "./half"]) {
    const started = Date.now();
    const run = await dap([`launch ${adapter} calc.py`, "sessions", "threads"]);
    expect([adapter, run]).toEqual([adapter, { code: 0, out: expect.stringMatching(/^ERR: terminated .+\nsession gone\nERR: no-session .+\n$/), err: "" }]);
    expect([adapter, Date.now() - started < 3500]).toEqual([adapter, true]);
  }
  // Nothing can end the adapter by a request any more, so the client has done it.
  const pid = Number(readFileSync(join(dir, "deaf.pid"), "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
});
