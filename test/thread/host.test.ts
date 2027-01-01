// The program that carries a session without a terminal, with a small script in the place of the session.
import { expect, test } from "bun:test";
import { join } from "node:path";

const host = join(import.meta.dir, "../../src/thread/host.mjs");
/** Asks these questions as the engine does, and hands back on stderr what it is told. It ends after the last one. */
const session = (questions: object[]) => `
  let told = 0;
  process.stdin.on("data", (chunk) => {
    process.stderr.write(chunk);
    told += String(chunk).split("\\n").length - 1;
    if (told >= ${questions.length}) process.exit(0);
  });
  for (const question of ${JSON.stringify(questions)}) console.log(JSON.stringify({ type: "extension_ui_request", ...question }));
`;

test("the session learns of every question it waits on, with the hint of a field when there is one", async () => {
  const questions = [
    { id: "a", method: "input", title: "Which branch?", placeholder: "feature/name" },
    { id: "b", method: "input", title: "Why?" },
  ];
  const carried = Bun.spawn([process.execPath, host], {
    stdin: new Blob([JSON.stringify({ command: process.execPath, args: ["-e", session(questions)], cwd: import.meta.dir, idleMs: 10_000, questionMs: 10_000 })]),
    stdout: "ignore",
    stderr: "pipe",
  });
  const told = (await new Response(carried.stderr).text()).trim().split("\n").map((line) => JSON.parse(line) as { params: { waiting: object[] } });
  expect(await carried.exited).toBe(0);
  expect(told.at(-1)!.params.waiting).toEqual([
    { request_id: "a", kind: "input", title: "Which branch?", placeholder: "feature/name" },
    { request_id: "b", kind: "input", title: "Why?" },
  ]);
});
