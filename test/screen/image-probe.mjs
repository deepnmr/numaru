import { spawn } from "node:child_process";
import {
  World,
  check,
  scriptLayer,
  parseEvents,
} from "../../scripts/e2e/lib.mjs";
import { join } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
export async function imageProbe(world) {
  const layer = join(world.root, "image-layer");
  mkdirSync(layer);
  writeFileSync(
    join(layer, "layer.json"),
    JSON.stringify({
      name: "image-check",
      version: "0.1.0",
      level: 1,
      engine: "^1.3.0",
      main: "index.mjs",
    }),
  );
  writeFileSync(
    join(layer, "index.mjs"),
    `export default api=>{api.registerTool({name:'pixel',description:'One pixel',parameters:{type:'object',properties:{},additionalProperties:false},async execute(){return {content:[{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]}}})}`,
  );
  world.script([{ toolCalls: [{ name: "pixel", arguments: {} }] }]);
  await world.link();
  const proc = spawn(
    world.nmrPath,
    [
      "--layer",
      scriptLayer,
      "--trust-layer",
      "--layer",
      layer,
      "--trust-layer",
      "--mode",
      "json",
      "--print",
      "--model",
      "script/main",
      "pixel",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: world.env(),
      cwd: world.work,
      timeout: 15000,
    },
  );
  const r = { stdout: "", stderr: "" };
  proc.stdout.on("data", (c) => (r.stdout += c));
  proc.stderr.on("data", (c) => (r.stderr += c));
  await new Promise((done) => proc.once("close", done));
  r.events = parseEvents(r.stdout);
  check(
    r.events.some(
      (e) =>
        e.message?.role === "toolResult" &&
        e.message.content.some(
          (p) =>
            p.type === "image" &&
            p.data ===
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        ),
    ),
    r.stderr + r.stdout.slice(-1800),
  );
}
export async function checkImage() {
  const w = new World("pixel");
  try {
    await imageProbe(w);
  } finally {
    w.cleanup();
  }
}
