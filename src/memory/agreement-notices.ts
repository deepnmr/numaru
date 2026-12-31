// Rules of the person that found no room among the agreements. They wait beside the record of flagged agreements until
// a session in which the person sees a notice tells them, once for each request.
import { join } from "node:path";
import { LockTimeout, withLockSync } from "../core/lock.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { agreementId, findAgreement, type Agreement, type Refusal } from "./agreements.ts";
import { maskSecrets } from "./files.ts";
import type { Repo } from "./repo.ts";

/** Requests that are remembered, so that a batch that runs again does not bring up the same one again. */
export const rememberedRequests = 256;

interface Waiting {
  text: string;
  limit: number;
}
interface State {
  waiting: Waiting[];
  /** Requests behind the waiting rules. */
  asked: string[];
  /** Requests the person was told about. */
  told: string[];
}

const fileOf = (repo: Repo) => join(repo.runtime, "agreements-refused.json");
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
function load(repo: Repo): State {
  const saved = readJsonFile(fileOf(repo));
  if (!isRecord(saved)) return { waiting: [], asked: [], told: [] };
  const waiting = Array.isArray(saved.waiting) ? saved.waiting.filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.text === "string") : [];
  return { waiting: waiting.map((item) => ({ text: item.text as string, limit: Number(item.limit) || 0 })), asked: strings(saved.asked), told: strings(saved.told) };
}
const save = (repo: Repo, { waiting, asked, told }: State) =>
  writePrivateFile(fileOf(repo), `${JSON.stringify({ waiting, asked: asked.slice(-rememberedRequests), told: told.slice(-rememberedRequests) })}\n`);
const locked = <T>(repo: Repo, waitMs: number, change: () => T): T =>
  withLockSync(join(ensurePrivateDir(join(repo.runtime, "locks")), "agreement-notices"), change, { waitMs });

/** Puts refused rules on the list. The same rule from several requests is one line. */
export function queueRefusals(repo: Repo, refused: readonly Refusal[], limit: number): void {
  if (refused.length === 0) return;
  locked(repo, 2000, () => {
    const state = load(repo);
    const waiting = new Map(state.waiting.map((item) => [agreementId(item.text), item]));
    const asked = new Set(state.asked);
    const fresh = refused.filter(({ key }) => !state.told.includes(key) && !asked.has(key));
    if (fresh.length === 0) return;
    for (const { key, text } of fresh) {
      // Nothing was committed, so nothing has looked for secrets yet.
      const shown = maskSecrets(text);
      asked.add(key);
      waiting.set(agreementId(shown), { text: shown, limit });
    }
    save(repo, { ...state, waiting: [...waiting.values()], asked: [...asked] });
  });
}

/** Tells what waits, all in one notice, and takes it off the list. A rule that found its place since is not told. */
export function tellRefusals(repo: Repo, items: readonly Agreement[], show: (notice: string) => void): void {
  if (load(repo).waiting.length === 0) return;
  try {
    locked(repo, 200, () => {
      const { waiting, asked, told } = load(repo);
      const missing = waiting.filter(({ text }) => findAgreement(items, text) < 0);
      if (missing.length > 0)
        show(
          [
            ...missing.map(({ text, limit }) => `! Not kept, the list of agreements is full (${limit}): "${text}"`),
            "/agreements shows the list, /agreements drop <id> makes room. Then state the rule again, or write it with /agreements add <rule>.",
          ].join("\n"),
        );
      save(repo, { waiting: [], asked: [], told: [...told, ...asked] });
    });
  } catch (error) {
    // Another session is at it; what it leaves is told with the next request.
    if (!(error instanceof LockTimeout)) throw error;
  }
}
