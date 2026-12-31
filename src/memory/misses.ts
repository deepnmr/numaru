// Dreams that left system/ at or above the size they aimed for. What one could not make smaller, the next one cannot
// either, so the tree they left is remembered: no dream starts for its size again until system/ has changed.
import { join } from "node:path";
import { isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { maskSecrets } from "./files.ts";
import type { Repo } from "./repo.ts";

export interface Miss {
  /** Id of the git tree of system/. */
  tree: string;
  total: number;
  target: number;
  /** The largest files. */
  files: { path: string; tokens: number }[];
  at: string;
  /** The person was told. */
  told?: true;
}
const keptMisses = 8;
const maxBytes = 256 * 1024;
const missesFile = (runtime: string) => join(runtime, "dream-misses.json");

export const systemTree = (repo: Repo, rev: string): string | undefined => {
  const { code, stdout } = repo.run(["rev-parse", "--verify", "--quiet", `${rev}:system`], { accept: "any" });
  return code === 0 ? stdout.trim() || undefined : undefined;
};

const isMiss = (value: unknown): value is Miss =>
  isRecord(value) &&
  typeof value.tree === "string" &&
  typeof value.total === "number" &&
  typeof value.target === "number" &&
  Number.isFinite(Date.parse(String(value.at))) &&
  Array.isArray(value.files) &&
  value.files.every((file) => isRecord(file) && typeof file.path === "string" && typeof file.tokens === "number");

/** Oldest first. A file that cannot be read counts as empty: the worst that follows is one more dream. */
export function readMisses(runtime: string): Miss[] {
  try {
    const saved = readJsonFile(missesFile(runtime));
    return Array.isArray(saved) ? saved.filter(isMiss).slice(-keptMisses) : [];
  } catch {
    return [];
  }
}
export function writeMisses(runtime: string, misses: readonly Miss[]): void {
  let kept = misses.slice(-keptMisses);
  while (Buffer.byteLength(JSON.stringify(kept)) >= maxBytes) kept = kept.slice(1);
  writePrivateFile(missesFile(runtime), `${JSON.stringify(kept)}\n`);
}

/** Names of files come from a job, so nothing in them may steer the screen. */
const plain = (path: string) => maskSecrets(path).replace(/\p{C}+/gu, " ");
export const missLine = ({ at, total, target, files }: Miss): string =>
  [
    `The dream of ${new Date(at).toISOString().slice(0, 10)} left system/ at about ${total} tokens; its aim was below ${target}.`,
    ...(files.length > 0 ? [`Largest notes: ${files.map(({ path, tokens }) => `${plain(path)} (${tokens})`).join(", ")}.`] : []),
    "No dream starts for the size again until system/ changes. Move what is not needed every time to reference/, or raise memory.compileWarnTokens.",
  ].join(" ");
