import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type Store } from "../../src/thread/db.ts";
import { enqueue, settleSend, type Mode, type Sender, type Sent } from "../../src/thread/messages.ts";

/** Writes a saved session the way the engine does. */
export function saveSession(agentDir: string, id: string, options: { cwd: string; name?: string; entries?: object[] }): string {
  const { cwd, name, entries = [] } = options;
  const folder = join(agentDir, "sessions", `--${cwd.replace(/^\//, "").replaceAll("/", "-")}--`);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
  const at = "2026-01-01T00:00:00.000Z";
  const lines: object[] = [{ type: "session", id, cwd, timestamp: at }, ...(name ? [{ type: "session_info", id: "n1", name, timestamp: at }] : []), ...entries];
  writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  return file;
}
export function world() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-thread-")));
  let time = 1_800_000_000_000;
  const store = openStore(dir, () => time);
  return {
    dir,
    store,
    tick: (ms: number) => void (time += ms),
    end() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export const agent = (id: string, more: Partial<Sender> = {}): Sender => ({ principal: `session:${id}`, node: id, actor: id, origin: { session: id }, ...more });

let counter = 0;
export async function send(store: Store, sender: Sender, target: string, more: { body?: string; mode?: Mode; expected_turn?: number; key?: string; collapse_key?: string } = {}): Promise<Sent> {
  const request = { sender, target, body: more.body ?? "hello", mode: more.mode ?? "auto", expected_turn: more.expected_turn, key: more.key ?? `k${++counter}`, collapse_key: more.collapse_key } as const;
  const written = await enqueue(store, request);
  return "settled" in written ? written.settled : settleSend(store, request, written.fresh, true);
}
export function ok<T extends { kind: string }>(result: T): Extract<T, { kind: "ok" }> {
  if (result.kind !== "ok") throw new Error(JSON.stringify(result));
  return result as Extract<T, { kind: "ok" }>;
}
/** Code and details of a refusal, for toMatchObject. */
export const errorOf = (result: unknown): object => {
  const { error } = result as { error?: { code: string; details?: object } };
  return error ? { code: error.code, ...error.details } : { code: undefined, result };
};
