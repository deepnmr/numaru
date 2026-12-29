// Removes old proof from the project a session works in, a while after the session started.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FeatureModule } from "../contract.ts";
import { memoryRole, workerRole } from "../core/launch.ts";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";
import { settingsOf } from "../core/settings.ts";
import { sweepEvidence, type SweepResult } from "./sweep.ts";

export interface EvidenceSettings {
  retentionDays: number;
}
const defaults: EvidenceSettings = { retentionDays: 30 };
const schema = {
  type: "object",
  additionalProperties: false,
  properties: {
    retentionDays: {
      type: "integer",
      minimum: 0,
      maximum: 3650,
      description: "Days without a change after which screenshots, pictures, handoffs and the folders of finished work in .numaru/ are removed; 0 keeps them",
    },
  },
};
const delayMs = 10_000;
const keptLines = 500;

/** A wrong value would be replaced by the default, and removing files on a guess is not allowed. */
export function unreadable(problems: readonly string[]): string[] {
  return problems.filter((problem) => !problem.startsWith("$.") || problem.startsWith("$.evidence"));
}

export function createEvidenceFeature(options: { delayMs?: number; now?: () => number } = {}): FeatureModule {
  return {
    name: "evidence",
    settings: { schema, defaults: { ...defaults } },
    setup(api, shared) {
      // What the sweep did, for whoever asks later; nothing is shown in the session.
      const record = (cwd: string, result: SweepResult & { retentionDays?: number; problems?: string[] }) => {
        if (result.removed.length === 0 && result.failed.length === 0 && result.problems === undefined) return;
        const file = join(ensurePrivateDir(shared.configRoot()), "evidence-retention.jsonl");
        const before = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).slice(1 - keptLines) : [];
        writePrivateFile(file, `${[...before, JSON.stringify({ at: new Date(options.now?.() ?? Date.now()).toISOString(), cwd, ...result })].join("\n")}\n`);
      };
      api.on("session_start", (_event, context) => {
        if (process.env[workerRole] || process.env[memoryRole]) return;
        const cwd = context.session.cwd();
        setTimeout(() => {
          try {
            const problems = unreadable(settingsOf(api).problems().found);
            if (problems.length > 0) return record(cwd, { removed: [], failed: [], skipped: "the settings cannot be read", problems });
            const { retentionDays } = shared.settings<EvidenceSettings>("evidence");
            record(cwd, { retentionDays, ...sweepEvidence(cwd, { retentionDays, now: options.now?.() ?? Date.now(), configRoot: shared.configRoot() }) });
          } catch {
            // A sweep that cannot run removes nothing, and the session goes on.
          }
        }, options.delayMs ?? delayMs).unref();
      });
    },
  };
}

export const evidence: FeatureModule = createEvidenceFeature();
