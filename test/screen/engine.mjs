import { strict as assert } from "node:assert";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  cpSync,
  appendFileSync,
} from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../../scripts/e2e/lib.mjs";
import { rpc } from "../../scripts/e2e/layers/level2/rpc.mjs";
export const tree = { action: "tree", args: { win: "w" } },
  capture = {
    action: "capture",
    args: { target: { kind: "window", key: "w" } },
  },
  status = { action: "status", args: {} },
  press = (ref = "Mark", route = "background") => ({
    action: "press",
    args: { win: "w", ref, gen: "g", route, params: {} },
  });
export function permissions(w, rules = []) {
  mkdirSync(w.agentDir(), { recursive: true });
  writeFileSync(
    join(w.agentDir(), "engine.json"),
    JSON.stringify({ permissions: { default: "allow", rules } }),
  );
}
export async function setup(
  w,
  { enabled = true, rules = [], disabled = [], treePipe } = {},
) {
  const layer = join(w.root, "layer");
  for (const name of ["layer.json", "src", "agents", "skills"])
    if (existsSync(join(repoRoot, name)))
      cpSync(join(repoRoot, name), join(layer, name), { recursive: true });
  const log = join(w.root, "calls");
  const record =
    'import {appendFileSync as trace} from "node:fs"; trace(' +
    JSON.stringify(log) +
    ',"load\\n");\n';
  appendFileSync(join(layer, "src/screen/runtime.ts"), record);
  const child = join(repoRoot, "test/screen/child.mjs");
  appendFileSync(
    join(layer, "src/screen/backend.ts"),
    "\nlaunchers[process.platform]=async()=>({file:process.execPath,args:" +
      JSON.stringify(treePipe ? [child, log, treePipe] : [child, log]) +
      ",cwd:process.cwd(),env:{}})\n",
  );
  // Only this temporary copy gets scripted dialog responses. The real engine still chooses tools and enforces its permission rules.
  const entry = join(layer, "src/screen/index.ts");
  let code = readFileSync(entry, "utf8");
  assert.ok(code.includes("async execute(input, c) {"));
  code = code.replace(
    "async execute(input, c) {",
    `async execute(input,c){trace(${JSON.stringify(log)},'execute\\n');if(process.env.SCREEN_DIALOG){c={...c,ui:{...c.ui,hasUI:true,select:async()=>"this session only",confirm:async t=>!t.startsWith('Share')||process.env.SCREEN_DIALOG==='yes'}}}`,
  );
  writeFileSync(
    entry,
    'import {appendFileSync as trace} from "node:fs";\n' + code,
  );
  // Seed only process memory in the private test layer through fake UI.
  appendFileSync(
    join(layer, "src/screen/policy.ts"),
    "\nawait new Permissions(" +
      JSON.stringify(join(w.home, ".numaru")) +
      ').allow({key:"mac:apple:example",name:"Example"},"tree",{hasUI:true,select:async()=>"allow until nmr exits"},new AbortController().signal);\n',
  );
  permissions(w, [{ tool: "bash", match: "*", action: "allow" }, ...rules]);
  w.settings({ screen: { enabled }, disabled });
  w.extraEnv = { SSH_CLIENT: "", SSH_CONNECTION: "", SSH_TTY: "" };
  await w.link(layer);
  return () =>
    existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
}
export function script(w, inputs) {
  w.script(
    inputs.map((args, i) => ({
      match: "^step " + i + "$",
      toolCalls: [{ name: "screen", arguments: args }],
    })),
  );
}
export const end = (events, name = "screen") =>
  events.filter((e) => e.type === "tool_execution_end" && e.toolName === name);
export function results(w) {
  return w
    .modelLog()
    .flatMap((e) => e.toolResults ?? [])
    .filter((e) => e.toolName === "screen");
}
export async function run(w, inputs) {
  script(w, inputs);
  const session = await rpc(w);
  try {
    for (const i of inputs.keys()) await session.turn("step " + i);
    return session.events;
  } finally {
    await session.close();
  }
}
export function entries(w) {
  return w
    .sessionFiles()
    .flatMap((file) =>
      readFileSync(file, "utf8").trim().split("\n").map(JSON.parse),
    )
    .filter((e) => JSON.stringify(e).includes("numaru:screen") && e.data?.stage)
    .map((e) => e.data);
}
export async function printRun(w, inputs) {
  w.script(
    inputs.map((args, i) => ({
      ...(i ? { onTool: "screen" } : { match: "start" }),
      times: 1,
      toolCalls: [{ name: "screen", arguments: args }],
    })),
  );
  const result = await w.ask("start");
  assert.equal(result.code, 0, result.stderr);
  assert.ok(
    result.events.some((e) => e.type === "agent_end"),
    JSON.stringify(result.events.slice(-2)),
  );
  return result.events;
}
export { assert, rpc };
