import { agreementDefaults, type AgreementSettings } from "./agreements.ts";
import type { Limits } from "./compile.ts";
import type { AutoIdentity } from "./files.ts";
import type { DreamSettings } from "./dream.ts";
import type { Sandbox } from "./jobs.ts";
import type { PeopleLimits } from "./people.ts";
import type { RuntimeLimits } from "./retention.ts";
import type { TriggerSettings } from "./schedule.ts";
import { isRecord } from "../core/private-files.ts";

export interface Settings {
  /** Characters of the list of saved notes in the prompt. */
  promptBudget: number;
  /** Name the notes that match a request. */
  recall: boolean;
  agent: string;
  autoIdentity: AutoIdentity;
  reflection: { enabled: boolean; trigger: TriggerSettings; category: string; timeoutMinutes: number; sandbox: Sandbox };
  nudge: { enabled: boolean; everyUserTurns: number };
  facts: { enabled: boolean; debounceSettles: number; model: string };
  dream: DreamSettings;
  people: PeopleLimits;
  agreements: AgreementSettings;
  soul: { editNotice: boolean };
  projection: Limits;
  compileWarnTokens: number;
  runtime: RuntimeLimits;
  projects?: Record<string, unknown>;
}

export const defaults: Settings = {
  promptBudget: 2000,
  recall: true,
  agent: "auto",
  autoIdentity: "git",
  reflection: { enabled: true, trigger: { stepCount: 25, onCompaction: true }, category: "quick", timeoutMinutes: 15, sandbox: "auto" },
  nudge: { enabled: true, everyUserTurns: 10 },
  facts: { enabled: true, debounceSettles: 4, model: "" },
  dream: { enabled: true, idleMinutes: 30, minHoursBetween: 24, shutdownLaunch: true, autoSelectMax: 5, autoSelectMaxChars: 150_000 },
  people: { enabled: true, maxEntries: 40, maxEntryChars: 200 },
  agreements: { ...agreementDefaults },
  soul: { editNotice: true },
  projection: { maxEntriesPerDirectory: 40, maxBytes: 24_576 },
  compileWarnTokens: 30_000,
  runtime: { retentionDays: 7, abandonedJournalDays: 14, discardUnreflectedJournals: false, completionsDays: 30, passBudgetMs: 60_000, maxBytes: 2 * 1024 ** 3 },
};

const flag = (description: string) => ({ type: "boolean", description });
const count = (minimum: number, maximum: number, description: string) => ({ type: "integer", minimum, maximum, description });
const group = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, properties });
const properties = {
  promptBudget: count(200, 20_000, "Characters of the list of saved notes in the prompt"),
  recall: flag("Name saved notes that match a request"),
  agent: { type: "string", minLength: 1, maxLength: 80, description: "auto gives every project folder its own memory; the same name in several projects shares one" },
  autoIdentity: { type: "string", enum: ["git", "path"], description: "For agent auto: git gives all linked worktrees of a repository the memory of its main checkout; path gives every folder its own" },
  reflection: group({
    enabled: flag("Reflect on finished work in the background"),
    trigger: group({
      stepCount: count(0, 10_000, "Answers since the last reflection that start one; 0 never does"),
      onCompaction: flag("Reflect after the conversation was compacted"),
    }),
    category: { type: "string", minLength: 1, maxLength: 64, description: "Model category for reflections and dreams; without configured models the model of the session is used" },
    timeoutMinutes: count(1, 240, "Time limit of one job"),
    sandbox: { type: "string", enum: ["auto", "required", "off"], description: "Write protection around the job; required does not run without it" },
  }),
  nudge: group({
    enabled: flag("Remind the agent to save when it has not for a while"),
    everyUserTurns: count(1, 1000, "Requests without a saved memory before the reminder"),
  }),
  facts: group({
    enabled: flag("Extract facts from the conversation in the background"),
    debounceSettles: count(1, 1000, "Finished answers between two extractions"),
    model: { type: "string", maxLength: 200, description: "provider/model; empty takes the category quick when configured, else the model of the session" },
  }),
  dream: group({
    enabled: flag("Tidy the whole memory now and then"),
    idleMinutes: count(0, 10_000, "Quiet time before a dream; 0 never starts one"),
    minHoursBetween: count(1, 10_000, "Hours between two automatic dreams"),
    shutdownLaunch: flag("Dream when a session ends"),
    autoSelectMax: count(1, 10, "Conversations in one dream"),
    autoSelectMaxChars: count(10_000, 10_000_000, "Bytes of conversation in one dream"),
  }),
  people: group({
    enabled: flag("Keep records about people"),
    maxEntries: count(1, 100, "Lines on one card"),
    maxEntryChars: count(50, 500, "Characters of one line"),
  }),
  agreements: group({
    enabled: flag("Count how often standing agreements with the person were broken"),
    needsHumanThreshold: count(1, 100, "Breaks after which an agreement needs the person"),
    maxItems: count(1, 500, "Agreements kept at most"),
  }),
  soul: group({ editNotice: flag("Show when persona, identity or boundaries were changed in the background") }),
  projection: group({
    maxEntriesPerDirectory: count(0, 10_000, "File names per folder in the prompt; 0 shows all"),
    maxBytes: count(0, 10_000_000, "Size of the list of file names in the prompt; 0 sets no limit"),
  }),
  compileWarnTokens: count(100, 10_000_000, "Size of system/ that brings a warning; from 80% on a dream is started"),
  runtime: group({
    retentionDays: count(0, 3650, "Idle days after which the record of a conversation that was reflected on goes"),
    abandonedJournalDays: count(0, 3650, "Idle days after which the record of a conversation that was not reflected on goes, when that is turned on"),
    discardUnreflectedJournals: flag("Remove records nothing was reflected on yet, and only while reflection works"),
    completionsDays: count(0, 3650, "Days the results of reflections and dreams are kept"),
    passBudgetMs: count(1000, 600_000, "Time one clean-up of a memory may take; the next one goes on from there"),
    maxBytes: count(0, 1024 ** 4, "Size of runtime/ in bytes; /doctor warns from 80% on; 0 sets no limit"),
  }),
};
export const schema = {
  ...group({
    ...properties,
    projects: { type: "object", additionalProperties: group(properties), description: "Other values for single projects, by the absolute path of the folder" },
  }),
};

const overlay = (base: unknown, over: unknown): unknown =>
  isRecord(base) && isRecord(over) ? { ...base, ...Object.fromEntries(Object.entries(over).map(([key, value]) => [key, overlay(base[key], value)])) } : (over ?? base);
/** Defaults, then the stored values, then those of the project; a group may name only some of its values. */
export function effective(stored: Partial<Settings>, cwd: string): Settings {
  const all = overlay(defaults, stored) as Settings;
  return overlay(all, stored.projects?.[cwd]) as Settings;
}
