import { afterEach } from "bun:test";
import { guard } from "../../src/guard/index.ts";
import { createFake, text } from "../support/fake-api.ts";
import { Runtime } from "../../src/screen/runtime.ts";
import type { ScreenBackend } from "../../src/screen/backend.ts";
import type {
  Input,
  Op,
  Output,
  Reply,
  Intent,
  NodeInfo,
  Failure,
  Item,
} from "../../src/screen/wire.ts";
export const app = { key: "mac:apple:example", name: "Notes" };
export const box = { x: -800, y: 0, w: 400, h: 300 };
export const point = { x: 0, y: 0, frame: "f" };
export const node: NodeInfo = {
  ref: "r",
  role: "button",
  name: "Mark",
  actions: ["press"],
  states: ["enabled"],
};
export const shot = {
  target: { kind: "window" as const, key: "w" },
  frame: "f",
  width: 1,
  height: 1,
  usable: true,
  regions: [{ pixels: { x: 0, y: 0, w: 1, h: 1 }, logical: box, sx: 1, sy: 1 }],
  png64:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
export class Backend implements ScreenBackend {
  app = { ...app };
  item = {
    key: "w",
    app: app.key,
    name: "Board",
    bounds: { ...box },
    scale: 2,
  };
  probe: Output["probe"] = {
    local: true,
    display: true,
    lock: "unlocked",
    stopReady: true,
    holder: "Host",
    rights: [
      { name: "accessibility", state: "granted", setting: "AX" },
      { name: "recording", state: "granted", setting: "Recording" },
    ],
  };
  nodes = [node];
  name = "Mark";
  hit = "r";
  focused = true;
  truncated = false;
  events: Op[] = [];
  intent?: Intent;
  count = 0;
  release = true;
  seen = "changed";
  frame = shot;
  blocked = false;
  elapsed = 0;
  hook: ((op: Op) => Promise<void>) | undefined;
  commitFails: Failure | undefined;
  features: string[] = [];
  /** Running apps and open windows when a test sets them; else the one app and its window. */
  apps: Item[] | undefined;
  windows: Item[] | undefined;
  installed: Item[] = [];
  launched: string[] = [];
  /** How many more inspections find the person working in the app. */
  busy = 0;
  async request<K extends Op>(
    op: K,
    a: Input[K],
    signal: AbortSignal,
  ): Promise<Reply[K]> {
    this.events.push(op);
    await this.hook?.(op);
    if (signal.aborted) throw Error("Stopped");
    let data: Output[Op];
    switch (op) {
      case "hello":
        data = {
          platform: process.platform,
          helperBuild: "test",
          features: this.features,
          limits: { lineBytes: 8388608, nodes: 500, textChars: 2048 },
        };
        break;
      case "probe":
        data = this.probe;
        break;
      case "list":
        data = {
          partial: false,
          items:
            (a as Input["list"]).kind === "apps"
              ? (this.apps ?? [this.app])
              : (this.windows ?? [this.item]),
        };
        break;
      case "tree":
        data = {
          gen: "g" + ++this.count,
          nodes: this.nodes,
          truncated: this.truncated,
        };
        break;
      case "capture":
        data = this.frame;
        break;
      case "locate":
        data = { ref: this.hit };
        break;
      case "inspect":
        this.intent = (a as Input["inspect"]).intent;
        data = {
          app: this.app.key,
          win: this.item.key,
          ticket: "once",
          name: this.name,
          role: "button",
          risk: [],
          focused: this.focused,
          expiresMs: 30000,
          proof: "changed",
          route: this.intent.route,
          ...(this.features.includes("in-use") ? { inUse: this.busy-- > 0 } : {}),
        };
        break;
      case "find":
        data = { items: this.installed };
        break;
      case "launch":
        this.launched.push((a as Input["launch"]).app);
        data = { launched: true };
        break;
      case "commit":
        if (this.commitFails) return { ok: false, error: this.commitFails } as Reply[K];
        if (this.seen === "none") this.elapsed += 500;
        data = {
          released: this.release,
          restored: true,
          focusChanges: 0,
          observed: this.seen,
          route: this.intent!.route,
        };
        break;
      case "menus":
        data = {
          gen: "g1",
          items: [{ ref: "r", path: [this.name], enabled: true }],
        };
        break;
      default:
        throw Error("unexpected " + op);
    }
    return { ok: true, data } as Reply[K];
  }
  async stop() {
    this.blocked = true;
    return {
      stopped: true,
      released: this.release,
      remainingKeys: 0,
      remainingButtons: 0,
    };
  }
  async close() {
    this.blocked = true;
  }
  get commits() {
    return this.events.filter((e) => e === "commit").length;
  }
}
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
});
export function rig() {
  const fake = createFake(guard);
  const b = new Backend();
  const clock = { time: 0 };
  const rt = new Runtime(
    fake.shared,
    async () => b,
    () => clock.time,
    async (ms) => {
      clock.time += ms;
    },
  );
  fake.hasUI = true;
  fake.answers.select = () => "this session only";
  fake.answers.confirm = true;
  const context = { ...fake.context(), toolCallId: "t", update: () => {} };
  const checks: string[] = [];
  context.ui.confirm = async (title) => {
    checks.push(title);
    return fake.answers.confirm ?? false;
  };
  let seq = 0;
  const call = async (action: string, args: Record<string, unknown> = {}) =>
    text(
      await rt.execute(
        { action, args },
        { ...context, toolCallId: "t" + ++seq },
      ),
    );
  const tree = () => call("tree", { win: "w" });
  const press = (args: Record<string, unknown> = {}) =>
    call("press", { win: "w", gen: "g1", ref: "r", params: {}, ...args });
  const capture = () => call("capture", { target: shot.target });
  cleanups.push(async () => {
    await rt.dispose();
    rt.acknowledgeRelease();
    fake.dispose();
  });
  return { fake, b, clock, rt, context, checks, call, tree, press, capture };
}
