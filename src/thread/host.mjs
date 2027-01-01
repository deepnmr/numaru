// Carries one session that has no terminal: keeps its process fed, and ends it when it has had nothing to do for a while.
// Reads its order as JSON from stdin. The questions of the session arrive here. It learns of them through the layer request
// `thread.host` and hands back an answer with a `thread_host` event.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

process.umask(0o077);
const spec = JSON.parse(readFileSync(0, "utf8"));
const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: ["pipe", "pipe", "inherit"] });
const asking = new Set(["select", "confirm", "input", "editor"]);
const questions = new Map();
let working = false;
let idle;

const send = (record) => {
  if (child.stdin.writable) child.stdin.write(`${JSON.stringify(record)}\n`);
};
const tell = (params) => send({ type: "layer_request", layer: "numaru", method: "thread.host", params });
function rest() {
  clearTimeout(idle);
  if (!working && questions.size === 0) idle = setTimeout(stop, spec.idleMs);
}
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  child.stdin.end();
  setTimeout(() => child.kill("SIGTERM"), 5000).unref();
  setTimeout(() => child.kill("SIGKILL"), 10000).unref();
}
const waiting = () => [...questions.values()].map(({ entry }) => entry);
function close(id, answer) {
  const question = questions.get(id);
  if (!question) return false;
  clearTimeout(question.timer);
  questions.delete(id);
  send({ type: "extension_ui_response", id, ...answer });
  tell({ waiting: waiting(), closed: id });
  rest();
  return true;
}
function onEvent(data) {
  if (data.stop === true) return stop();
  const { id, answer: { request_id, ...answer } } = data;
  tell({ reply: { id, taken: close(request_id, answer) } });
}
function onRecord(record) {
  if (record.type === "agent_start") working = true;
  else if (record.type === "agent_settled") working = false;
  else if (record.type === "layer_event" && record.layer === "numaru" && record.name === "thread_host") return onEvent(record.data);
  else if (record.type === "extension_ui_request" && asking.has(record.method)) {
    const { id, method, title, message, options, placeholder } = record;
    const entry = { request_id: id, kind: method, title: [title, message].filter(Boolean).join("\n").slice(0, 2000), ...(options ? { options } : {}), ...(placeholder ? { placeholder: placeholder.slice(0, 2000) } : {}) };
    // Nobody may be there to answer. Taking the question back counts as "no".
    questions.set(id, { entry, timer: setTimeout(() => close(id, { cancelled: true }), spec.questionMs) });
    tell({ waiting: waiting() });
  } else return;
  rest();
}

let buffer = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    onRecord(record);
  }
});
child.stdin.on("error", () => {});
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, stop);
rest();
