// A worker process that a test plays by hand: it says what the worker does, and sees what it was told.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FeatureModule } from "../../src/contract.ts";
import { waiting } from "../../src/core/waiting.ts";
import { delegate } from "../../src/delegate/index.ts";
import { models } from "../../src/models/index.ts";
import type { WorkersService } from "../../src/services.ts";
import { createWorkers } from "../../src/workers/index.ts";
import type { WorkerProcessOptions } from "../../src/workers/process.ts";
import { createFake } from "../support/fake-api.ts";

export interface Played {
  options: WorkerProcessOptions;
  said: string[];
  closed: boolean;
  /** The worker answers and its turn ends. */
  answer(text: string): void;
  fail(error: string): void;
  crash(): void;
}
const tick = () => new Promise((done) => setTimeout(done, 5));
export const settled = async () => {
  for (let i = 0; i < 3; i++) await tick();
};

export function world(...extra: FeatureModule[]) {
  const played: Played[] = [];
  const workers = createWorkers((options) => {
    const file = options.sessionFile ?? join(options.sessionDir, "session.jsonl");
    const write = (role: string, stopReason: string, text: string) => {
      mkdirSync(options.sessionDir, { recursive: true });
      writeFileSync(file, `${JSON.stringify({ type: "message", message: { role, stopReason, content: [{ type: "text", text }] } })}\n`, { flag: "a" });
    };
    const worker: Played = {
      options,
      said: [],
      closed: false,
      answer(text) {
        write("assistant", "stop", text);
        options.on({ kind: "settled", text, error: undefined, model: options.model });
      },
      fail: (error) => options.on({ kind: "settled", text: "", error, model: options.model }),
      crash: () => options.on({ kind: "ended", reason: "killed" }),
    };
    played.push(worker);
    queueMicrotask(() => options.on({ kind: "opened", sessionFile: file, sessionId: `s-${played.length}` }));
    return {
      say(message) {
        worker.said.push(message);
        write("user", "", message);
        options.on({ kind: "started" });
      },
      close: () => void (worker.closed = true),
    };
  });
  const fake = createFake(
    waiting,
    { name: "location", setup: (api) => void (api.layer.dir = fileURLToPath(new URL("../../", import.meta.url))) },
    models,
    delegate,
    workers,
    ...extra,
  );
  fake.activeTools = ["read", "bash", "edit", "write", "task", "workflow", "todo", "web_search"];
  const cwd = join(fake.home, "project");
  mkdirSync(cwd);
  const context = fake.api.context;
  fake.api.context = () => {
    const value = context();
    return { ...value, cwd, session: { ...value.session, cwd: () => cwd } };
  };
  return { fake, played, cwd, service: fake.shared.service<WorkersService>("workers"), last: () => played.at(-1)! };
}
