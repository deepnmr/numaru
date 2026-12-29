// The session finder of the coding-agent-sessions skill on sessions that numaru really wrote: it lists them, finds one
// by its prompt, reads it back by a prefix of its id, takes its end alone by its path, and the skill names its finder.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec, repoRoot } from "../lib.mjs";

export default async function scenario(world) {
  equal((await world.ask("sessions-marker-first")).code, 0, "first session");
  const second = await world.ask("sessions-marker-second");
  equal(second.code, 0, second.stderr);
  const files = world.sessionFiles();
  equal(files.length, 2, "two sessions were written");
  const headers = files.map((file) => JSON.parse(readFileSync(file, "utf8").split("\n")[0]));

  const finder = join(repoRoot, "skills", "coding-agent-sessions", "scripts", "sessions.mjs");
  const run = async (...args) => {
    const done = await exec("node", [finder, ...args], { cwd: world.work, env: world.env(), timeoutMs: 60_000 });
    equal([done.code, done.stderr], [0, ""], `finder ${args.join(" ")}`);
    return JSON.parse(done.stdout);
  };
  const listed = await run("list", "--platform", "numaru");
  equal(listed.results.map((item) => item.id).sort(), headers.map((header) => header.id).sort(), "both sessions of numaru are listed");
  check(listed.results.every((item) => item.cwd === headers[0].cwd && item.model), "with folder and model");

  const found = await run("find", "--query", "marker-second", "--query", "no such words");
  equal(found.queries.map((item) => item.count), [1, 0], "one wording finds it, the other nothing");
  const hit = found.results[0];
  equal([hit.platform, hit.match_reasons[0].field], ["numaru", "first_user_message"], "found as a numaru session by its prompt");
  check(hit.detail_hint.includes(`read ${hit.id} --platform numaru`), hit.detail_hint);

  const read = await run("read", hit.id.slice(0, -6), "--platform", "numaru");
  equal(read.count, 1, "a prefix of the id is enough");
  equal(read.results[0].prompts.first_user_message, "sessions-marker-second", "the prompt comes back whole");
  check(read.results[0].events.some((event) => event.type === "message" && event.message.role === "assistant"), "with the answer among the events");

  const size = statSync(hit.path).size;
  const tail = await run("tail", "--path", hit.path, "--max-bytes", String(size - 1));
  equal([tail.truncated, tail.range.end_byte, tail.range.file_bytes], [true, size, size], "the end of the transcript, not all of it");
  check(tail.events.length === read.results[0].events.length - 1 && tail.events[0].record.type !== "session", "only the first line is missing");
  const head = await run("head", hit.id, "--platform", "numaru");
  equal([head.path, head.events[0].record.id, head.range.start_byte], [hit.path, hit.id, 0], "the beginning by the id");
  check(head.range.end_byte <= 32_768, "no more than the default piece");

  const skill = readFileSync(join(repoRoot, "skills", "coding-agent-sessions", "SKILL.md"), "utf8");
  check(skill.includes("scripts/sessions.mjs"), "the skill names the finder");
}
