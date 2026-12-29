import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// A TypeScript 7 shaped package around the classic parser: its API client starts the compiler the way 7.1 does
// (stderr inherited from the caller), and the compiler can stay alive after the client closes, as in #18089.
const script = fileURLToPath(new URL("../../skills/programming/scripts/check-typescript.mjs", import.meta.url));
const classic = createRequire(import.meta.url).resolve("typescript");
const nodePath = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();

const compiler = `const fs = require("node:fs");
const net = require("node:net");
const args = process.argv.slice(2);
fs.writeFileSync(process.env.STANDIN_PID, String(process.pid));
process.stderr.write("stand-in compiler started\\n");
const pipe = args.includes("--pipe") ? args[args.indexOf("--pipe") + 1] : undefined;
const linger = () => {
  if (!process.env.STANDIN_RELEASE) process.exit(0);
  setInterval(() => fs.existsSync(process.env.STANDIN_RELEASE) && process.exit(0), 50);
};
if (pipe) {
  // Opens its socket a little late, so the checker has to wait for it.
  setTimeout(() => {
    fs.mkdirSync(pipe, { mode: 0o700 });
    net.createServer((socket) => socket.on("close", linger)).listen(pipe + "/socket");
  }, 150);
} else {
  process.stdin.resume();
  process.stdin.on("end", linger);
}
`;

const client = (classicPath: string) => `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const ts = require(${JSON.stringify(classicPath)});
const exe = path.join(__dirname, "..", "..", "..", "bin", "tsc");
class API {
  constructor(options) { this.options = options; }
  async connect() {
    if (this.options.pipe) {
      await new Promise((ok, no) => {
        const socket = net.createConnection(this.options.pipe, () => { this.socket = socket; ok(); });
        socket.once("error", (error) => no(new Error("Socket error: " + error.message)));
      });
      return;
    }
    this.child = spawn(exe, ["--api", "--async", "--cwd", this.options.cwd], { stdio: ["pipe", "pipe", "inherit"] });
    await new Promise((ok) => this.child.once("spawn", ok));
  }
  async createSnapshot() {
    await this.connect();
    const program = { getSourceFile: async (file) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true) };
    return { getDefaultProjectForFile: async () => ({ program }), dispose: async () => {} };
  }
  async close() {
    this.socket?.destroy();
    this.child?.stdin.end();
  }
}
module.exports = { API };
`;

let dir = "";
let caller = "";
const pidFile = () => join(dir, "compiler.pid");
const release = () => join(dir, "release");
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-tspipe-")));
  caller = join(dir, "caller");
});
afterEach(async () => {
  writeFileSync(release(), "");
  if (existsSync(pidFile())) {
    const pid = Number(readFileSync(pidFile(), "utf8"));
    for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(20);
  }
  rmSync(dir, { recursive: true, force: true });
});

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function put(relative: string, text: string) {
  const file = join(caller, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** A caller project with the stand-in TypeScript 7; `helpers` adds the two files the checker reads to start the compiler itself. */
function project(helpers: boolean) {
  const home = "node_modules/typescript";
  put(`${home}/package.json`, JSON.stringify({ name: "typescript", version: "7.1.2", exports: { "./package.json": "./package.json", "./async": "./dist/api/async/api.js", "./ast": "./dist/ast/index.js" } }));
  put(`${home}/dist/ast/index.js`, `module.exports = require(${JSON.stringify(classic)});\n`);
  put(`${home}/dist/api/async/api.js`, client(classic));
  put(`${home}/compiler.cjs`, compiler);
  const exe = put(`${home}/bin/tsc`, `#!/bin/sh\nexec ${JSON.stringify(nodePath)} "$(dirname "$0")/../compiler.cjs" "$@"\n`);
  chmodSync(exe, 0o755);
  if (helpers) {
    put(`${home}/dist/api/nodeProcess.js`, `exports.getDefaultExePath = () => ${JSON.stringify(exe)};\n`);
    put(`${home}/dist/api/options.js`, `exports.getAPIProcessArgs = (options) => ["--api", "--async", "--cwd", options.cwd];\n`);
  }
  put("clean.ts", "export const answer: number = 42;\n");
  put("bad.ts", "declare const raw: string;\nexport const order = raw as any;\n");
}

function check(file: string, env: Record<string, string> = {}) {
  const started = Date.now();
  // Pipes for stdout and stderr, read to their end, as a shell tool reads them.
  const done = spawnSync(nodePath, [script, file], { cwd: caller, encoding: "utf8", timeout: 10_000, env: { ...process.env, STANDIN_PID: pidFile(), ...env } });
  return { ...done, ms: Date.now() - started };
}

test("a compiler that stays alive after close does not hold the caller's pipes", () => {
  project(true);
  const done = check("clean.ts", { STANDIN_RELEASE: release() });
  expect(done.error).toBeUndefined();
  expect(done.status).toBe(0);
  expect(done.stdout).toContain("No violations in 1 file(s).");
  expect(done.stderr).toContain("stand-in compiler started");
  expect(done.ms).toBeLessThan(5_000);
  expect(alive(Number(readFileSync(pidFile(), "utf8")))).toBe(true);
});

test("findings come out when the checker starts the compiler itself", () => {
  project(true);
  const done = check("bad.ts");
  expect(done.status).toBe(1);
  expect(done.stderr).toMatch(/bad\.ts:2:\d+: \[no-any-assertion\]/);
});

test("a TypeScript without the start helpers, or a socket path too long, falls back to the client's own start", () => {
  project(false);
  expect(check("clean.ts")).toMatchObject({ status: 0, stdout: expect.stringContaining("No violations in 1 file(s).") });
  project(true);
  const long = join(dir, "t".repeat(Math.max(1, 110 - dir.length)));
  mkdirSync(long);
  expect(check("bad.ts", { TMPDIR: long })).toMatchObject({ status: 1, stderr: expect.stringContaining("[no-any-assertion]") });
});
