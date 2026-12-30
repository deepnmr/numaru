import { join } from "node:path";
import type { Readable } from "node:stream";
import { existsSync, readdirSync, rmSync, lstatSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";
import type { Point, Region, Output, Item } from "./wire.ts";
export function logical(point: Point, regions: Region[]) {
  const hits = regions.filter(
    ({ pixels: p }) =>
      point.x >= p.x &&
      point.y >= p.y &&
      point.x < p.x + p.w &&
      point.y < p.y + p.h,
  );
  const r = hits[0];
  if (
    hits.length !== 1 ||
    !r ||
    ![r.sx, r.sy].every((s) => Number.isFinite(s) && s > 0)
  )
    throw Error("StaleFrame");
  return {
    x: r.logical.x + (point.x - r.pixels.x) / r.sx,
    y: r.logical.y + (point.y - r.pixels.y) / r.sy,
  };
}
export class Frames {
  private frames = new Map<
    string,
    { data: Omit<Output["capture"], "png64">; geometry: string; at: number }
  >();
  remember(data: Output["capture"], item: Item, at: number) {
    const { png64, ...meta } = data;
    this.frames.set(item.key, {
      data: meta,
      geometry: JSON.stringify(item),
      at,
    });
    return meta;
  }
  check(p: Point, item: Item, now: number) {
    const frame = this.frames.get(item.key);
    if (
      !frame ||
      frame.data.frame !== p.frame ||
      !frame.data.usable ||
      frame.geometry !== JSON.stringify(item) ||
      now - frame.at >= 10000 ||
      p.x >= frame.data.width ||
      p.y >= frame.data.height
    )
      throw Error("StaleFrame");
    return logical(p, frame.data.regions);
  }
  clear() {
    this.frames.clear();
  }
}
export function sweep(root: string) {
  const dir = join(root, "screen", "captures");
  if (!existsSync(dir)) return;
  ensurePrivateDir(join(root, "screen"));
  ensurePrivateDir(dir);
  for (const name of readdirSync(dir)) {
    const m = /^(\d+)-[a-f0-9-]{36}$/.exec(name);
    if (!m) continue;
    if (Date.now() - lstatSync(join(dir, name)).mtimeMs > 86400000) {
      rmSync(join(dir, name), { force: true, recursive: true });
      continue;
    }
    try {
      process.kill(Number(m[1]), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH")
        rmSync(join(dir, name), { force: true, recursive: true });
    }
  }
}
export class Captures {
  private dir: string;
  private files: string[] = [];
  private rpcInput: Readable | undefined;
  private readonly revoke = () => {
    try {
      this.close();
    } catch (error) {
      // Don't interrupt the engine's EOF handler. Session disposal still calls close.
      if (!(error instanceof Error)) throw error;
    }
  };
  constructor(root: string) {
    this.dir = join(
      root,
      "screen",
      "captures",
      process.pid + "-" + randomUUID(),
    );
  }
  share(data: Output["capture"], rpcInput?: Readable) {
    // RPC teardown may stall before session_shutdown reaches the layer.
    if (rpcInput?.readableEnded) throw Error("Stopped");
    if (rpcInput && !this.rpcInput) {
      this.rpcInput = rpcInput;
      rpcInput.once("end", this.revoke);
    }
    const image = Buffer.from(data.png64, "base64");
    if (
      image.length > 4194304 ||
      image.length < 24 ||
      image.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      image.readUInt32BE(16) !== data.width ||
      image.readUInt32BE(20) !== data.height
    )
      throw Error("InvalidCapture");
    ensurePrivateDir(join(this.dir, "../.."));
    ensurePrivateDir(join(this.dir, ".."));
    const path = join(ensurePrivateDir(this.dir), randomUUID() + ".png");
    while (this.files.length >= 4) {
      rmSync(this.files[0]!, { force: true });
      this.files.shift();
    }
    writePrivateFile(path, image);
    this.files.push(path);
    return path;
  }
  close() {
    this.rpcInput?.off("end", this.revoke);
    this.rpcInput = undefined;
    rmSync(this.dir, { recursive: true, force: true });
  }
}
