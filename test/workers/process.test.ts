// The RPC conversation with a worker process, played by hand: what it is told and what the worker makes of its answers.
import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { drive, type WorkerEvent, type WorkerProcessOptions } from "../../src/workers/process.ts";

function engine() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => true,
    unref: () => {},
  });
  const told: Record<string, unknown>[] = [];
  let rest = "";
  child.stdin.on("data", (chunk: Buffer) => {
    rest += chunk.toString();
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) told.push(JSON.parse(line) as Record<string, unknown>);
  });
  const events: WorkerEvent[] = [];
  const options = { on: (event: WorkerEvent) => events.push(event), dialog: async () => undefined } as unknown as WorkerProcessOptions;
  const worker = drive(child as unknown as ChildProcessWithoutNullStreams, options);
  const emit = (record: object) => child.stdout.write(`${JSON.stringify(record)}\n`);
  const prompts = () => told.filter((record) => record.type === "prompt");
  const flush = () => new Promise((done) => setTimeout(done, 5));
  return { worker, emit, prompts, events, flush, settled: () => events.filter((event) => event.kind === "settled") };
}
const answer = (text: string) => ({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });

test("a message that begins with a slash reaches the worker as text; /skill: still loads the skill", async () => {
  const { worker, prompts, flush } = engine();
  worker.say("/remember this");
  worker.say("/skill:git commit it");
  worker.say("plain");
  await flush();
  const messages = prompts().map((record) => String(record.message));
  expect(messages[0]).not.toStartWith("/");
  expect(messages[0]?.trim()).toBe("/remember this");
  expect(messages.slice(1)).toEqual(["/skill:git commit it", "plain"]);
});

test("a message refused while the turn ends does not fail the turn, and goes again after it", async () => {
  const { worker, emit, prompts, flush, settled } = engine();
  worker.say("go");
  await flush();
  emit({ type: "response", command: "prompt", id: prompts()[0]!.id, success: true, data: { disposition: "started" } });
  emit({ type: "agent_start" });
  emit(answer("first"));
  worker.say("one more thing");
  await flush();
  emit({ type: "response", command: "prompt", id: prompts()[1]!.id, success: false, error: "Cannot submit a prompt while compaction is in progress." });
  emit({ type: "agent_settled" });
  await flush();
  expect(settled()).toEqual([]);
  expect(prompts().map((record) => record.message)).toEqual(["go", "one more thing", "one more thing"]);
  emit({ type: "response", command: "prompt", id: prompts()[2]!.id, success: true, data: { disposition: "started" } });
  emit({ type: "agent_start" });
  emit(answer("second"));
  emit({ type: "agent_settled" });
  await flush();
  expect(settled()).toEqual([{ kind: "settled", text: "second", error: undefined, model: undefined }]);
});

test("a message refused when nothing runs is the answer", async () => {
  const { worker, emit, prompts, flush, settled } = engine();
  worker.say("go");
  await flush();
  emit({ type: "response", command: "prompt", id: prompts()[0]!.id, success: false, error: "No model selected." });
  await flush();
  expect(settled()).toEqual([{ kind: "settled", text: "", error: "No model selected.", model: undefined }]);
});
