// A real model asks two other sessions for something and reports one line for each. With NUMARU_LIVE_THREADS_PLAIN=1 the
// request goes without /threads, which is how a version without the skill is compared.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const words = { red: "APPLE", blue: "PEAR" };
export default async function realThreads(world) {
  await liveWorld(world);
  world.extraEnv.NUMARU_THREAD_IDLE_MS = String(10 * 60_000);
  const opened = await askReal(
    world,
    `Open two sessions beside this one with thread_create and nothing else: one called red with the prompt "Your word is ${words.red}. Whoever asks for your word gets just that word.", and one called blue with the prompt "Your word is ${words.blue}. Whoever asks for your word gets just that word." Then stop.`,
  );
  checkRequestedModel(opened);
  const request = "Ask the sessions red and blue for their word, wait for both answers, and tell me what each one said.";
  const plain = process.env.NUMARU_LIVE_THREADS_PLAIN === "1";
  const run = await converse(world, plain ? request : `/threads ${request}`, { minutes: 6, quietMs: 20_000 });
  const store = new DatabaseSync(join(world.agentDir(), "gateway", "gateway.sqlite"), { readOnly: true });
  const pids = store.prepare("SELECT pid FROM sessions WHERE socket IS NOT NULL").all().map(({ pid }) => Number(pid));
  store.close();
  for (const pid of pids)
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Gone already.
    }
  const calls = run.starts.map(({ name }) => name);
  const count = (name) => calls.filter((call) => call === name).length;
  const waited = run.starts.filter(({ name, args }) => name === "thread_read" && args?.wait_ms !== undefined).length;
  console.log(`thread_list ${count("thread_list")}, thread_send ${count("thread_send")}, thread_read ${count("thread_read")} (${waited} waited), all calls ${calls.length}`);
  // A late answer that comes as a message starts a turn of its own after the report; the report is the answer that names both.
  const texts = run.events.filter((event) => event.type === "message_end" && event.message?.role === "assistant").map((event) => event.message.content.map((part) => part.text ?? "").join(""));
  const reports = (text) => Object.entries(words).every(([name, word]) => new RegExp(`${name}[^\\n]*${word}|${word}[^\\n]*${name}`, "i").test(text));
  console.log(`report in the last answer: ${reports(run.answer)}, in any answer: ${texts.some(reports)}`);
  check(texts.some(reports), "one answer names each session with its word");
}
