import { execFile, spawn } from "node:child_process";
import { digest } from "./macos.ts";
import { once } from "node:events";
import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  ensurePrivateDir,
  writePrivateFile,
} from "../../core/private-files.ts";
import { streamBackend } from "../transport.ts";
import type { Input, Op, Reply } from "../wire.ts";
import type { CheckCommand } from "../backend.ts";

const run = promisify(execFile);
const ctl = "/bin/launchctl";
const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
const inspector = ["--peer-only"];
function xml(text: string) {
  if ([...text].some((c) => c.charCodeAt(0) < 32))
    throw Error("Invalid launch path");
  return (
    "<string>" +
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;") +
    "</string>"
  );
}
export function jobPlist(label: string, file: string, endpoint: string) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    "<key>Label</key>",
    xml(label),
    "<key>ProgramArguments</key><array>",
    xml(file),
    xml(endpoint),
    "</array>",
    "<key>LimitLoadToSessionType</key><string>Aqua</string>",
    // Only bootstrap (never login) loads this private plist. No restart or demand source.
    "<key>RunAtLoad</key><true/><key>LaunchOnlyOnce</key><true/>",
    "</dict></plist>",
  ].join("\n");
}
function privateDir(path: string) {
  const st = lstatSync(ensurePrivateDir(path));
  if (st.uid !== process.getuid?.() || (st.mode & 0o777) !== 0o700)
    throw Error("Unsafe screen folder");
  return path;
}
function frame(socket: Socket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const clear = () => {
      socket.off("readable", read);
      socket.off("close", failed);
      socket.off("end", failed);
      socket.off("error", failed);
    };
    const failed = () => {
      clear();
      reject(Error("Screen authentication failed"));
    };
    const read = () => {
      const b: unknown = socket.read(32);
      if (!Buffer.isBuffer(b)) return;
      if (b.length !== 32) return failed();
      clear();
      resolve(b);
    };
    socket
      .once("close", failed)
      .once("end", failed)
      .once("error", failed)
      .on("readable", read);
    read();
  });
}
async function authenticate(socket: Socket, secret: Buffer) {
  const nonce = await frame(socket);
  const mac = (role: string) =>
    createHmac("sha256", secret).update(role).update(nonce).digest();
  socket.write(mac("client"));
  if (!timingSafeEqual(await frame(socket), mac("helper")))
    throw Error("Screen authentication failed");
}
// Node exposes neither getpeereid nor LOCAL_PEERPID. Pass only the accepted
// descriptor to the verified binary's credential reader (no screen loop).
async function peerPid(socket: Socket, file: string) {
  const child = spawn(file, inspector, {
    env,
    timeout: 1500,
    stdio: ["ignore", "pipe", "ignore", socket],
  });
  let result = "";
  child.stdout!.on("data", (chunk: Buffer) => {
    result += chunk.toString();
  });
  const [code] = await once(child, "close");
  if (code !== 0) throw Error("Invalid helper peer");
  const pid = Number(result);
  if (!Number.isSafeInteger(pid) || pid <= 1)
    throw Error("Invalid helper peer");
  return pid;
}

export async function macChannel(
  cwd: string,
  file: string,
  check: CheckCommand,
  verified = digest(file),
) {
  if (
    process.env.SSH_TTY ||
    process.env.SSH_CONNECTION ||
    process.env.SSH_CLIENT
  )
    throw Error("RemoteSession");
  await check(ctl, ["managername"]);
  const manager = await run(ctl, ["managername"], { env, timeout: 2000 });
  if (manager.stdout.trim() !== "Aqua")
    throw Error(
      manager.stdout.trim() === "Background" ? "RemoteSession" : "NoDisplay",
    );
  const domain = "gui/" + process.getuid!();
  const tag = randomBytes(16).toString("hex");
  const label = "org.numaru.screen." + tag;
  const job = domain + "/" + label;
  const dir = join(privateDir(join(privateDir(cwd), "run")), tag);
  const plist = join(dir, "job.plist");
  // Always below sockaddr_un.sun_path even with a long or multibyte home path.
  const local = "/private/tmp/nmr-" + tag;
  const endpoint = join(local, "s");
  const bootstrap = ["bootstrap", domain, plist];
  const inspect = ["print", job];
  const remove = ["bootout", job];
  for (const [exe, argv] of [
    [file, [endpoint]],
    [file, inspector],
    [ctl, bootstrap],
    [ctl, inspect],
    [ctl, remove],
  ] as const)
    await check(exe, [...argv]);
  const server = createServer({ pauseOnConnect: true });
  const secret = randomBytes(32);
  let client: Socket | undefined;
  let started = false;
  let ownsLocal = false;
  let timer: NodeJS.Timeout | undefined;
  const cleanup = () => {
    secret.fill(0);
    clearTimeout(timer);
    if (server.listening) server.close();
    if (ownsLocal) rmSync(local, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  };
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      client?.destroy();
      if (started) {
        // Independent cleanup on both sides: the helper may have already removed itself.
        await run(ctl, remove, { env, timeout: 1500 }).catch(() => {});
      }
    })());
  mkdirSync(dir, { mode: 0o700 });
  try {
    mkdirSync(local, { mode: 0o700 });
    ownsLocal = true;
    privateDir(local);
    writePrivateFile(plist, jobPlist(label, file, endpoint));
    writePrivateFile(
      join(local, "auth"),
      JSON.stringify({
        pid: process.pid,
        path: realpathSync(process.execPath),
        secret: secret.toString("base64"),
      }),
    );
    const accepted = Promise.withResolvers<Socket>();
    server.on("error", accepted.reject);
    server.on("connection", (socket) => {
      if (client) return socket.destroy();
      client = socket;
      socket.on("error", () => {});
      server.close();
      accepted.resolve(socket);
    });
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("HelperUnavailable")), 5000);
    });
    server.listen(endpoint);
    await Promise.race([
      new Promise<void>((resolve) => server.once("listening", resolve)),
      accepted.promise,
      late,
    ]);
    chmodSync(endpoint, 0o600);
    if (digest(file) !== verified) throw Error("Helper changed");
    started = true;
    try {
      await run(ctl, bootstrap, { env, timeout: 2500 });
    } catch (error) {
      throw Error("NoDisplay", { cause: error });
    }
    const socket = await Promise.race([accepted.promise, late]);
    if (digest(file) !== verified) throw Error("Helper changed");
    const pid = await peerPid(socket, file);
    const state = await run(ctl, inspect, { env, timeout: 1000 });
    if (Number(/^\s*pid = (\d+)$/m.exec(state.stdout)?.[1]) !== pid)
      throw Error("Wrong launchd peer");
    await Promise.race([authenticate(socket, secret), late]);
    const captureKey = createHmac("sha256", secret)
      .update("capture-v1")
      .digest();
    return { socket, close, pid, job, endpoint, captureKey };
  } catch (error) {
    await close();
    throw error;
  } finally {
    cleanup();
  }
}
export function authorizeCapture(args: Input["capture"], key: Buffer) {
  const { permit, target, crop } = args;
  const expires = Date.now() + permit.deadlineMs;
  const fields = [
    "capture",
    permit.call,
    target.kind,
    target.key,
    String(expires),
    String(args.maxPx),
    crop ? [crop.x, crop.y, crop.w, crop.h].join(",") : "",
    ...(args.windows ?? []),
  ];
  const message = fields
    .map((field) => Buffer.byteLength(field) + ":" + field)
    .join("");
  return {
    ...args,
    authorization: {
      expires,
      mac: createHmac("sha256", key).update(message).digest("base64"),
    },
  };
}
export async function connectMac(
  cwd: string,
  file: string,
  check: CheckCommand,
  fault: (released: boolean) => void,
  verified = digest(file),
) {
  const { socket, close, captureKey } = await macChannel(
    cwd,
    file,
    check,
    verified,
  );
  socket.once("close", () => captureKey.fill(0));
  const backend = streamBackend(
    socket,
    socket,
    close,
    () => {
      void close();
    },
    fault,
    (fail) => socket.once("close", () => fail("EOF")),
  );
  socket.resume();
  return {
    ...backend,
    request<K extends Op>(
      op: K,
      args: Input[K],
      signal: AbortSignal,
    ): Promise<Reply[K]> {
      if (op === "capture")
        return backend.request(
          op,
          authorizeCapture(args as Input["capture"], captureKey) as Input[K],
          signal,
        );
      return backend.request(op, args, signal);
    },
  };
}
