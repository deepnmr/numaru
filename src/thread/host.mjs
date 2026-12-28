// Carries one session that has no terminal: keeps its process fed, and ends it when it has had nothing to do for a while.
// Reads its order as JSON from stdin. The session asks for what only this side can do (its name, its thinking level, the
// answers to its questions) through `thread_host` events, and hears back through the layer request `thread.host`.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

process.umask(0o077);
const spec = JSON.parse(readFileSync(0, "utf8"));
const child = spawn(spec.command, spec.args, { cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: ["pipe", "pipe", "inherit"] });
const passed = new Set(["set_session_name", "set_thinking_level", "get_available_thinking_levels"]);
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
function stop() {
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
function onEvent({ id, command }) {
  if (command?.type === "answer") {
    const { request_id, ...answer } = command.answer;
    tell({ reply: { id, ok: true, data: close(request_id, answer) } });
  } else if (passed.has(command?.type)) send({ ...command, id: `host:${id}` });
  else tell({ reply: { id, ok: false, error: "This is not passed on." } });
  rest();
}
function onRecord(record) {
  if (record.type === "agent_start") working = true;
  else if (record.type === "agent_settled") working = false;
  else if (record.type === "layer_event" && record.layer === "numaru" && record.name === "thread_host") return onEvent(record.data);
  else if (record.type === "response" && typeof record.id === "string" && record.id.startsWith("host:"))
    return tell({ reply: { id: record.id.slice(5), ok: record.success === true, data: record.data, error: record.error } });
  else if (record.type === "extension_ui_request" && asking.has(record.method)) {
    const { id, method, title, message, options } = record;
    const entry = { request_id: id, kind: method, title: [title, message].filter(Boolean).join("\n").slice(0, 2000), ...(options ? { options } : {}) };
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
