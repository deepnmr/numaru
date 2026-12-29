import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { guardFile, showLimits } from "../../src/memory/confine.ts";
import { createMemoryFeature } from "../../src/memory/index.ts";
import type { JobResult, RunFacts, TidySpec } from "../../src/memory/jobs.ts";
import { Repo } from "../../src/memory/repo.ts";
import { projectKey } from "../../src/memory/files.ts";
import { createFake, type Fake } from "../support/fake-api.ts";

export const good: JobResult = { code: 0, timedOut: false, stderr: "", blocked: false };
/** What a job does with the worktree it is given; returns its exit code and report. */
export type Work = (spec: TidySpec, git: (...args: string[]) => string) => { code?: number; report?: string; stderr?: string; timedOut?: boolean } | "lost";

export function world(options: { facts?: (input: Parameters<RunFacts>[0]) => unknown[] | JobResult; work?: Work } = {}) {
  const seen = { facts: [] as Parameters<RunFacts>[0][], jobs: [] as TidySpec[] };
  const ends: (() => void)[] = [];
  const fake = createFake(
    createMemoryFeature({
      async facts(spec) {
        seen.facts.push(spec);
        const result = options.facts?.(spec) ?? [];
        if (!Array.isArray(result)) return result;
        for (const fact of result) appendFileSync(spec.output, `${JSON.stringify(fact)}\n`);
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
  );
  fake.hasUI = true;
  const repo = new Repo(fake.shared.configRoot(), projectKey(fake.home));
  let entries = 0;
  /** Lets the session grow by one request and its answer, and ends the turn. */
  const turn = async (request: string, answer = "Done.", more: { aborted?: boolean } = {}) => {
    await fake.fire("input", { text: request, source: "interactive" });
    await fake.fire("before_agent_start", { prompt: request, systemPrompt: "BASE" });
    for (const [role, text] of [["user", request], ["assistant", answer]] as const) {
      const id = `m${++entries}`;
      append(fake, { type: "message", id, parentId: entries > 1 ? `m${entries - 1}` : null, timestamp: new Date().toISOString(), message: { role, content: [{ type: "text", text }] } });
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
