import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join } from "node:path";
import { listen, request } from "../../src/thread/endpoint.ts";

let dir = "";
beforeEach(() => {
  // Short, because the path of a socket is limited.
  dir = realpathSync(mkdtempSync("/tmp/numaru-ep-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const answer = async (type: string) => type;

test("only the right secret is answered", async () => {
  const open = await listen(dir, answer);
  expect(await request<string>(open, "hello")).toBe("hello");
  for (const secret of ["", "wrong", open.secret.replace(/^./, (first) => (first === "0" ? "1" : "0"))]) await expect(request({ ...open, secret }, "hello")).rejects.toThrow("closed the connection");
  const raw = createConnection(open.socket);
  raw.write(`${JSON.stringify({ secret: 5, type: "hello" })}\n`);
  let got = "";
  raw.on("data", (chunk) => (got += String(chunk)));
  await new Promise((done) => raw.on("close", done));
  expect(got).toBe("");
  open.close();
  expect(readdirSync(join(dir, "s"))).toEqual([]);
});

test("sockets of processes that are gone are removed, others stay", async () => {
  mkdirSync(join(dir, "s"), { mode: 0o700 });
  const names = [`999999-0123456789ab.sock`, `${process.ppid}-0123456789ab.sock`, "0123456789abcdef.sock"];
  for (const name of names) writeFileSync(join(dir, "s", name), "");
  const open = await listen(dir, answer);
  expect(names.map((name) => existsSync(join(dir, "s", name)))).toEqual([false, true, true]);
  open.close();
});

test("a taken name in the shared temporary folder does not keep a session from being reached", async () => {
  const long = join(dir, "long".repeat(30));
  mkdirSync(long);
  const shared = join(dir, "t");
  mkdirSync(shared);
  const user = `numaru-${process.getuid!()}`;
  const usual = await listen(long, answer, [shared]);
  expect(dirname(usual.socket)).toBe(join(shared, user));
  usual.close();
  rmSync(join(shared, user), { recursive: true });
  symlinkSync(long, join(shared, user));
  const other = await listen(long, answer, [shared]);
  expect(dirname(other.socket)).toStartWith(join(shared, `${user}-`));
  expect(await request<string>(other, "hello")).toBe("hello");
  other.close();
  expect(existsSync(dirname(other.socket))).toBe(false);
  expect(readdirSync(long)).toEqual([]);
});

test("an answer without an end is cut off", async () => {
  const socket = join(dir, "flood.sock");
  const server = createServer((connection) => {
    connection.on("error", () => {});
    connection.write("x".repeat(2 * 1024 * 1024));
  });
  await new Promise<void>((done) => server.listen(socket, done));
  await expect(request({ socket, secret: "s" }, "info", {}, 5000)).rejects.toThrow("too long");
  server.close();
});
