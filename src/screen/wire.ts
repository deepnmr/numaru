import { isRecord } from "../core/private-files.ts";
import {
  array,
  coord,
  empty,
  id,
  obj,
  one,
  qty,
  route,
  str,
  target,
  valid,
  queries,
  parse,
  mutations,
  crop,
} from "./schema.ts";
export type StopReason = "abort" | "user" | "close" | "fault";
export interface Release {
  stopped: boolean;
  released: boolean;
  remainingKeys: number;
  remainingButtons: number;
  interruptedId?: number;
}
export interface Permit {
  call: string;
  epoch: number;
  approved: string[];
  deadlineMs: number;
}
export interface Point {
  frame: string;
  x: number;
  y: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Region {
  pixels: Rect;
  logical: Rect;
  sx: number;
  sy: number;
}
export interface Target {
  kind: "window" | "display";
  key: string;
}
export interface Intent {
  action: (typeof mutations)[number];
  win: string;
  gen: string;
  ref: string;
  route: "foreground" | "background";
  params: Record<string, unknown>;
}
export interface Input {
  hello: { clientBuild: string; platform: string };
  probe: Record<string, never>;
  list: { kind: "apps" | "windows" | "displays"; app?: string };
  tree: { win: string; maxNodes: number };
  menus: { win: string };
  locate: { win: string; gen: string; point: Point };
  capture: {
    authorization?: { expires: number; mac: string };
    windows?: string[];
    target: Target;
    crop?: Rect;
    maxPx: number;
    permit: Permit;
  };
  inspect: { intent: Intent };
  commit: { ticket: string; permit: Permit };
  find: { name: string };
  launch: { app: string; permit: Permit };
  pulse: { epoch: number };
  stop: { epoch: number; reason: StopReason };
  close: Record<string, never>;
}
export interface Item {
  key: string;
  name: string;
  app?: string;
  bounds?: Rect;
  scale?: number;
}
export interface NodeInfo {
  ref: string;
  parent?: string;
  role: string;
  name: string;
  states: string[];
  value?: string;
  bounds?: Rect;
  actions: string[];
}
export interface Output {
  hello: {
    helperBuild: string;
    platform: string;
    features: string[];
    limits: { lineBytes: number; nodes: number; textChars: number };
  };
  probe: {
    local: boolean;
    display: boolean;
    lock: string;
    holder: string;
    rights: { name: string; state: string; setting: string }[];
    stopReady: boolean;
    blockedReason?: string;
  };
  list: { items: Item[]; partial: boolean };
  tree: {
    gen: string;
    nodes: NodeInfo[];
    focused?: string;
    truncated: boolean;
  };
  locate: { ref: string };
  menus: {
    gen: string;
    items: { ref: string; path: string[]; enabled: boolean }[];
  };
  capture: {
    frame: string;
    target: Target;
    width: number;
    height: number;
    regions: Region[];
    usable: boolean;
    png64: string;
  };
  inspect: {
    ticket: string;
    app: string;
    win: string;
    role: string;
    name: string;
    path?: string[];
    focused?: boolean;
    risk: string[];
    route: Intent["route"];
    proof: string;
    expiresMs: number;
    /** The person is working in this app right now. */
    inUse?: boolean;
  };
  commit: {
    route: Intent["route"];
    observed: string;
    focusChanges: number;
    restored: boolean;
    released: boolean;
  };
  find: { items: Item[] };
  launch: { launched: boolean };
  pulse: { epoch: number; stopReady: boolean };
  stop: Release;
  close: { closed: boolean; released: boolean };
}
export type Op = keyof Input;
export type Failure = {
  code: string;
  reason: string;
  need?: string;
  holder?: string;
  effect: "none" | "partial" | "unknown";
  released?: boolean;
};
export type Reply = {
  [K in Op]: { ok: true; data: Output[K] } | { ok: false; error: Failure };
};
export const lineLimit = 8388608;
const bool = { type: "boolean" },
  num = qty(Number.MAX_SAFE_INTEGER),
  scale = qty(65536, 0.0000001, "number"),
  bounds = obj({ x: coord, y: coord, w: scale, h: scale }),
  labels = array(id),
  name = str(2048, 0);
const permit = obj({
  call: id,
  epoch: num,
  approved: array(one("front", "consequence", "capture", "launch"), 4),
  deadlineMs: qty(30000, 1),
});
const send = {
  hello: obj({ clientBuild: id, platform: id }),
  probe: empty,
  list: queries.list,
  tree: queries.tree,
  menus: queries.menus,
  locate: queries.locate,
  capture: obj(
    {
      target,
      crop,
      maxPx: qty(4096, 1),
      permit,
      windows: array(id, 100),
      authorization: obj({ expires: num, mac: id }),
    },
    ["crop", "windows", "authorization"],
  ),
  commit: obj({ ticket: id, permit }),
  find: obj({ name: str(256) }),
  launch: obj({ app: id, permit }),
  pulse: obj({ epoch: num }),
  stop: obj({ epoch: num, reason: one("abort", "user", "close", "fault") }),
  close: empty,
};
const receive = {
  hello: obj({
    helperBuild: id,
    platform: id,
    features: labels,
    limits: obj({ lineBytes: num, nodes: num, textChars: num }),
  }),
  probe: obj(
    {
      local: bool,
      display: bool,
      lock: one("locked", "unlocked", "unknown"),
      holder: id,
      rights: array(
        obj({
          name: id,
          state: one("granted", "denied", "unknown"),
          setting: id,
        }),
      ),
      stopReady: bool,
      blockedReason: id,
    },
    ["blockedReason"],
  ),
  list: obj({
    items: array(
      obj({ key: id, name, app: id, bounds, scale }, [
        "app",
        "bounds",
        "scale",
      ]),
      500,
    ),
    partial: bool,
  }),
  tree: obj(
    {
      gen: id,
      nodes: array(
        obj(
          {
            ref: id,
            parent: id,
            role: id,
            name,
            states: labels,
            value: name,
            bounds,
            actions: labels,
          },
          ["value", "parent", "bounds"],
        ),
        500,
      ),
      focused: id,
      truncated: bool,
    },
    ["focused"],
  ),
  menus: obj({
    gen: id,
    items: array(obj({ ref: id, path: labels, enabled: bool }), 500),
  }),
  locate: obj({ ref: id }),
  capture: obj({
    frame: id,
    target,
    width: qty(4096, 1),
    height: qty(4096, 1),
    regions: array(
      obj({ pixels: bounds, logical: bounds, sx: scale, sy: scale }),
    ),
    usable: bool,
    png64: str(5592408),
  }),
  inspect: obj(
    {
      ticket: id,
      app: id,
      win: id,
      role: id,
      name,
      path: labels,
      focused: bool,
      risk: labels,
      route,
      proof: id,
      expiresMs: qty(30000, 1),
      inUse: bool,
    },
    ["path", "focused", "inUse"],
  ),
  commit: obj({
    route,
    observed: id,
    focusChanges: num,
    restored: bool,
    released: bool,
  }),
  find: obj({ items: array(obj({ key: id, name }), 50) }),
  launch: obj({ launched: bool }),
  pulse: obj({ epoch: num, stopReady: bool }),
  stop: obj(
    {
      stopped: bool,
      released: bool,
      remainingKeys: num,
      remainingButtons: num,
      interruptedId: num,
    },
    ["interruptedId"],
  ),
  close: obj({ closed: bool, released: bool }),
};
const failure = obj(
  {
    code: id,
    reason: str(2048),
    need: id,
    holder: id,
    effect: one("none", "partial", "unknown"),
    released: bool,
  },
  ["need", "holder", "released"],
);
export function encode(
  op: Op,
  args: Input[Op],
  sid: string,
  seq: number,
  ttlMs: number,
) {
  if (op === "inspect") {
    const { action, ...rest } = (args as Input["inspect"]).intent;
    if (
      !mutations.includes(action) ||
      Object.keys(args).length !== 1 ||
      !rest.route ||
      !parse({ action, args: rest })
    )
      throw Error("Protocol");
  } else if (!valid(send[op], args)) throw Error("Protocol");
  const s = JSON.stringify({ v: 1, id: seq, sid, op, ttlMs, args });
  if (Buffer.byteLength(s) > 65536) throw Error("Protocol");
  return s + "\n";
}
// JSON.parse alone silently overwrites duplicate keys, including escaped spellings.
export function decode<K extends Op>(
  line: string,
  op: K,
  sid: string,
  seq: number,
): Reply[K] {
  if (Buffer.byteLength(line) > lineLimit) throw Error("Protocol");
  const r: unknown = JSON.parse(line);
  const stack: Set<string>[] = [];
  for (const match of line.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    const token = match[0];
    if (token === "{") stack.push(new Set());
    else if (token === "}") stack.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      const level = stack.at(-1);
      if (!level || level.has(key)) throw Error("Protocol");
      level.add(key);
    }
  }
  if (
    !isRecord(r) ||
    r.v !== 1 ||
    r.id !== seq ||
    r.sid !== sid ||
    Object.keys(r).length !== 5 ||
    !(r.ok === true
      ? valid(receive[op], r.data)
      : r.ok === false && valid(failure, r.error))
  )
    throw Error("Protocol");
  return r as Reply[K];
}
