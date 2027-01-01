import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import type { FeatureModule } from "../../src/contract.ts";
import { guardFile, showLimits } from "../../src/memory/confine.ts";
import type { Payload } from "../../src/memory/facts.ts";
import { createMemoryFeature } from "../../src/memory/index.ts";
import type { JobResult, RunFacts, TidySpec } from "../../src/memory/jobs.ts";
import { byPerson } from "../../src/memory/origin.ts";
import { Repo } from "../../src/memory/repo.ts";
import { projectKey } from "../../src/memory/files.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

export const good: JobResult = { code: 0, timedOut: false, stderr: "", blocked: false };
/** What a job does with the worktree it is given; returns its exit code and report. */
export type Work = (spec: TidySpec, git: (...args: string[]) => string) => { code?: number; report?: string; stderr?: string; timedOut?: boolean } | "lost";

export function world(options: { facts?: (input: Parameters<RunFacts>[0]) => unknown[] | JobResult; work?: Work; also?: FeatureModule[] } = {}) {
  const seen = { facts: [] as Parameters<RunFacts>[0][], jobs: [] as TidySpec[] };
  const ends: (() => void)[] = [];
  const fake = createFake(
    createMemoryFeature({
      async facts(spec) {
        seen.facts.push(spec);
        const result = options.facts?.(spec) ?? [];
        if (!Array.isArray(result)) return result;
        // A fact of a test rests on the first row the person wrote, unless it names its source.
        const { entries } = JSON.parse(readFileSync(spec.input, "utf8")) as Payload;
        const source = entries.flatMap(({ conversation, rows }) => rows.filter(byPerson).map(({ message }) => ({ sessionId: conversation, messageId: message })))[0];
        for (const fact of result) appendFileSync(spec.output, `${JSON.stringify({ source, ...(fact as object) })}\n`);
        return good;
      },
      tidy(spec) {
        seen.jobs.push(spec);
        const git = (...args: string[]) => execFileSync("git", args, { cwd: spec.worktree, encoding: "utf8", stdio: "pipe" });
        mkdirSync(dirname(spec.message), { recursive: true });
        const proof = `proof-${seen.jobs.length}`;
        showLimits(guardFile(spec.message), proof);
        const result = options.work?.(spec, git) ?? {};
        const { promise, resolve } = Promise.withResolvers<void>();
        ends.push(() => {
          if (result !== "lost") {
            writeFileSync(join(spec.dir, "stdout.log"), result.report ?? "");
            writeFileSync(join(spec.dir, "stderr.log"), result.stderr ?? "");
            writeFileSync(join(spec.dir, "outcome.json"), JSON.stringify({ code: result.code ?? 0, signal: null, timedOut: result.timedOut ?? false, model: "fake/main", proof, worktree: spec.worktree }));
          }
          resolve();
        });
        return { pid: process.pid, warning: undefined, ended: promise };
      },
    }),
    ...(options.also ?? []),
  );
  fake.hasUI = true;
  const repo = new Repo(fake.shared.configRoot(), projectKey(fake.home));
  let entries = 0;
  /** Lets the session grow by one request and its answer, and ends the turn. `becomes`: what the engine made of the request. */
  const turn = async (request: string, answer = "Done.", more: { aborted?: boolean; source?: string; becomes?: string } = {}) => {
    const sent = more.becomes ?? request;
    await fake.fire("input", { text: request, source: more.source ?? "interactive" });
    await fake.fire("before_agent_start", { prompt: sent, systemPrompt: "BASE" });
    for (const [role, text] of [["user", sent], ["assistant", answer]] as const) {
      const id = `m${++entries}`;
      const message = { role, content: [{ type: "text", text }], timestamp: Date.now() };
      // As in the engine, the features hear of a message before the file holds it.
      if (role === "user") await fake.fire("message_end", { message });
      append(fake, { type: "message", id, parentId: entries > 1 ? `m${entries - 1}` : null, timestamp: new Date().toISOString(), message });
    }
    await fake.fire("agent_settled", { aborted: more.aborted ?? false });
    await Bun.sleep(5);
  };
  /** Ends the oldest job that is still at work. */
  const end = async () => {
    ends.shift()?.();
    await Bun.sleep(5);
  };
  return { fake, repo, seen, turn, end };
}
export const append = (fake: Fake, entry: unknown) => appendFileSync(join(fake.home, "session-1.jsonl"), `${JSON.stringify(entry)}\n`);
export const file = (description: string, body: string) => `---\ndescription: ${description}\n---\n${body}`;
