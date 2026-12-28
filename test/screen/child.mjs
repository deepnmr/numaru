import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const log = (line) => appendFileSync(process.argv[2], line + "\n");
const app = "mac:apple:example";
let treePipe = process.argv[3];
let intent;
const seen = new Set();
log("spawn");
function respond({ op, args }) {
  if (op !== "pulse") log(op);
  if (op === "tree" && treePipe) {
    appendFileSync(treePipe, "tree\n");
    treePipe = undefined;
  }
  switch (op) {
    case "hello":
      return {
        platform: process.platform,
        helperBuild: "1",
        features: [],
        limits: { lineBytes: 8388608, nodes: 500, textChars: 2048 },
      };
    case "pulse":
      return { epoch: args.epoch, stopReady: true };
    case "stop":
      return {
        released: true,
        remainingKeys: 0,
        remainingButtons: 0,
        stopped: true,
      };
    case "close":
      return { closed: true, released: true };
    case "probe":
      return {
        holder: "Fixture",
        stopReady: true,
        lock: "unlocked",
        local: true,
        display: true,
        rights: [
          { name: "accessibility", state: "granted", setting: "AX" },
          { name: "recording", state: "granted", setting: "Recording" },
        ],
      };
    case "list":
      return {
        partial: false,
        items: [
          args.kind === "apps"
            ? { key: app, name: "Example" }
            : { key: "w", app, name: "Owned" },
        ],
      };
    case "tree":
      return {
        gen: "g",
        nodes: ["Mark", "Delete", "Partial"].map((name) => ({
          name,
          ref: name,
          role: "button",
          actions: ["press"],
          states: [],
        })),
        truncated: false,
      };
    case "capture":
      return {
        frame: "f",
        width: 1,
        height: 1,
        usable: true,
        regions: [],
        target: args.target,
        png64:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      };
    case "inspect":
      intent = args.intent;
      return {
        ticket: "t",
        win: "w",
        app,
        role: "button",
        name: intent.ref,
        route: intent.route,
        risk: [],
        proof: "changed",
        expiresMs: 30000,
      };
    case "commit":
      if (intent.ref === "Partial") throw Error("Partial");
      return {
        released: true,
        route: intent.route,
        restored: true,
        focusChanges: 0,
        observed: "changed",
      };
    default:
      throw Error("Protocol");
  }
}
for await (const s of createInterface({ input: process.stdin })) {
  const r = JSON.parse(s);
  if (seen.has(r.id)) throw Error("duplicate id");
  seen.add(r.id);
  const envelope = { id: r.id, v: 1, sid: r.sid };
  try {
    console.log(JSON.stringify({ ...envelope, ok: true, data: respond(r) }));
  } catch (e) {
    console.log(
      JSON.stringify({
        ...envelope,
        ok: false,
        error: {
          code: e.message,
          reason: e.message,
          effect: "partial",
          released: true,
        },
      }),
    );
  }
}
log("EOF");
