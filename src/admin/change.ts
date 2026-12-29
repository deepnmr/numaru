// Changes to numaru's settings through a tool. Only the keys listed here can change, never one that grants or withholds
// a permission, trust, a guard or what runs on this computer. The person confirms every change on a screen; a copy of
// the file is kept before it, and a receipt takes it back as long as nobody changed the file since.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Api, Context, FeatureModule, JsonSchema, Shared, ToolResult } from "../contract.ts";
import { textResult } from "../contract.ts";
import { isRecord, writePrivateFile } from "../core/private-files.ts";
import { schemaProblems } from "../core/schema.ts";
import type { GuardService } from "../services.ts";
import { composeSettings } from "../shared.ts";

type Values = Record<string, unknown>;
const each = (prefix: string, keys: string) => keys.split(" ").map((key) => `${prefix}.${key}`);
/** What a tool may change: choices of model, limits, sizes and switches of comfort. */
export const editable: ReadonlySet<string> = new Set([
  ...each("models", "mainFallback exclude strictModel sync.auto sync.maxAgeHours"),
  "profile.active",
  ...each("todo", "continue maxNudges maxAutoTurns"),
  ...each("memory", "promptBudget recall nudge.enabled nudge.everyUserTurns facts.enabled facts.debounceSettles facts.model compileWarnTokens soul.editNotice"),
  ...each("memory.reflection", "enabled trigger.stepCount trigger.onCompaction category timeoutMinutes"),
  ...each("memory.dream", "enabled idleMinutes minHoursBetween shutdownLaunch autoSelectMax autoSelectMaxChars"),
  ...each("memory", "people.enabled people.maxEntries people.maxEntryChars projection.maxEntriesPerDirectory projection.maxBytes"),
  ...each("delegate", "maxConcurrent maxQueued timeoutMinutes"),
  ...each("workers", "perModel total"),
  ...each("team", "maxMembers maxParallel maxMinutes"),
  ...each("graph", "maxNodes maxRuns maxPromptBytes heartbeatMs historyLimit historyMax"),
  "claims.nudge",
  ...each("aside", "contextChars timeoutMs"),
  ...each("format", "mode maxFileBytes timeoutMs"),
  ...each("codetools", "timeoutMs diagnosticsWaitMs maxChars afterEdit"),
  ...each("web", "timeoutSeconds maxBytes"),
  "xsearch.model",
  ...each("image", "model maxCount timeoutSeconds"),
  "background.maxRunning",
  ...each("goal", "maxIdleTurns maxAutoTurns"),
  ...each("ulw", "keywords continue"),
  ...each("kibitzer", "enabled maxItems category sidecarMaxTokens maxConcurrentWakes toolBudget queryExpansion"),
  ...each("kibitzer.eventCaps", "toolArgs resultHead assistant prompt"),
  ...each("panel", "enabled width minColumns usagePollSeconds"),
  ...each("panel.sections", "session goal context usage agents tools files memory"),
  "instructions.rulesBudget",
  "admin.updateCheck",
]);
/** A string a listed key takes: a model, a category, a mode or a width. Free text never goes through a tool. */
const plain = /^[A-Za-z0-9][A-Za-z0-9._:/%+-]{0,119}$/;
const credential = /^(?:sk-|pk-|rk-|ghp_|gho_|ghs_|github_pat_|glpat-|hf_|gsk_|xai-|xox[abpr]-|AKIA|AIza)/i;
const keptBackups = 50;

export interface Receipt {
  id: string;
  at: string;
  before_sha256: string;
  after_sha256: string;
  changed: { path: string; from: unknown; to: unknown }[];
  /** The edit made the file; taking it back removes it. */
  created: boolean;
}
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const at = (value: unknown, path: string[]): unknown => path.reduce<unknown>((part, key) => (isRecord(part) ? part[key] : undefined), value);
function placed(value: Values, path: string[], next: unknown): Values {
  const [key, ...rest] = path;
  const copy = { ...value };
  if (rest.length > 0) copy[key!] = placed(isRecord(copy[key!]) ? (copy[key!] as Values) : {}, rest, next);
  else if (next === undefined) delete copy[key!];
  else copy[key!] = next;
  return copy;
}
const shown = (value: unknown) => (value === undefined ? "(default)" : JSON.stringify(value));

/** The settings changes of tools, and the command by which the person takes the last one back. */
export function changeTool(api: Api, shared: Shared, modules: () => Promise<readonly FeatureModule[]>) {
  const file = () => api.settings.path();
  const folder = () => join(dirname(file()), "settings-backups");
  const read = () => (existsSync(file()) ? readFileSync(file(), "utf8") : undefined);
  const secret = (text: string) => credential.test(text) || (shared.hasService("guard") && shared.service<GuardService>("guard").holdsSecret(text));
  const out = (value: unknown, error = false): ToolResult => textResult(JSON.stringify(value, null, 1), undefined, error);

  /** Why a value may not go to a key, or nothing. */
  function wrongValue(path: string, value: unknown): string | undefined {
    if (!editable.has(path)) return `${path} cannot be changed by a tool. Only choices of model, limits, sizes and switches of comfort can; permissions, trust, guards, what runs on this computer and where data goes stay with the person, in ${file()}`;
    const strings = Array.isArray(value) ? value : [value];
    const bad = strings.find((one) => typeof one === "string" && (!plain.test(one) || secret(one)));
    if (bad !== undefined) return `${path}: ${JSON.stringify(String(bad).slice(0, 40))} is no model, name or mode; free text is not set by a tool`;
    if (value !== null && typeof value === "object" && !Array.isArray(value)) return `${path}: takes a value, not an object`;
    return undefined;
  }

  async function edit(edits: { path: string; value?: unknown }[], context: Context): Promise<ToolResult> {
    if (edits.length === 0) return out({ error: "edit needs edits: [{path, value}]; a value left out goes back to the default" }, true);
    const refused = edits.map((one) => wrongValue(one.path, one.value)).filter((why): why is string => why !== undefined);
    if (refused.length) return out({ error: "nothing was changed", refused }, true);
    const before = read();
    let stored: Values;
    try {
      const parsed: unknown = before === undefined ? {} : JSON.parse(before);
      if (!isRecord(parsed)) throw new Error("the file holds no JSON object");
      stored = parsed;
    } catch (error) {
      return out({ error: `nothing was changed: ${file()} cannot be read (${error instanceof Error ? error.message : String(error)})` }, true);
    }
    let next = stored;
    for (const one of edits) next = placed(next, one.path.split("."), one.value);
    const { schema } = composeSettings(await modules());
    const problems = schemaProblems(next, schema as JsonSchema).map((problem) => problem.replace(/^\$\.?/, ""));
    if (problems.length) return out({ error: "nothing was changed", problems }, true);
    const changed = edits.map((one) => ({ path: one.path, from: at(stored, one.path.split(".")), to: one.value })).filter((one) => JSON.stringify(one.from) !== JSON.stringify(one.to));
    if (changed.length === 0) return out({ changed: [], note: "the file already says so; nothing was written" });
    if (!context.ui.hasUI) return out({ error: "nothing was changed: a change of the settings is confirmed by the person on a screen, and this session has none" }, true);
    const asked = await context.ui.confirm("Change numaru settings?", [...changed.map((one) => `${one.path}: ${shown(one.from)} -> ${shown(one.to)}`), "", `A copy of ${file()} is kept; /settings-revert takes the change back.`].join("\n"));
    if (!asked) return out({ error: "the person said no; nothing was changed" }, true);
    // The file may have changed while the question waited.
    if (read() !== before) return out({ error: `nothing was changed: ${file()} changed while the person was asked; ask again` }, true);
    const text = `${JSON.stringify(next, null, 2)}\n`;
    // The names sort in the order of the changes, also when two come within one millisecond.
    stamp = Math.max(Date.now(), stamp + 1);
    const id = `${new Date(stamp).toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
    const receipt: Receipt = { id, at: new Date().toISOString(), before_sha256: before === undefined ? "" : sha256(before), after_sha256: sha256(text), changed, created: before === undefined };
    if (before !== undefined) writePrivateFile(join(folder(), `${id}.json`), before);
    writePrivateFile(join(folder(), `${id}.receipt.json`), `${JSON.stringify(receipt, null, 2)}\n`);
    writePrivateFile(file(), text);
    prune();
    return out({ receipt, note: "in use from now on; settings change with op revert and this receipt id, or the person types /settings-revert" });
  }

  let stamp = 0;
  function receipts(): Receipt[] {
    if (!existsSync(folder())) return [];
    return readdirSync(folder())
      .filter((name) => name.endsWith(".receipt.json"))
      .sort()
      .flatMap((name) => {
        try {
          const value: unknown = JSON.parse(readFileSync(join(folder(), name), "utf8"));
          return isRecord(value) && typeof value.id === "string" ? [value as unknown as Receipt] : [];
        } catch {
          return [];
        }
      });
  }
  function prune(): void {
    for (const old of receipts().slice(0, -keptBackups))
      for (const name of [`${old.id}.json`, `${old.id}.receipt.json`]) rmSync(join(folder(), name), { force: true });
  }

  async function revert(id: string | undefined, ui: Context["ui"]): Promise<{ error?: string; reverted?: Receipt }> {
    const all = receipts();
    const receipt = id === undefined ? all.at(-1) : all.find((one) => one.id === id);
    if (!receipt) return { error: id === undefined ? "no change of a tool was kept" : `no receipt ${id}; known: ${all.map((one) => one.id).join(", ") || "none"}` };
    const now = read();
    if ((now === undefined ? "" : sha256(now)) !== receipt.after_sha256) return { error: `${file()} changed after ${receipt.id}; taking it back would undo those changes too. Change it by hand, or take back the newer change first` };
    const backup = join(folder(), `${receipt.id}.json`);
    if (!receipt.created && !existsSync(backup)) return { error: `the copy of ${receipt.id} is gone` };
    if (!ui.hasUI) return { error: "taking a change back is confirmed by the person on a screen, and this session has none" };
    const asked = await ui.confirm("Take back the settings change?", receipt.changed.map((one) => `${one.path}: ${shown(one.to)} -> ${shown(one.from)}`).join("\n"));
    if (!asked) return { error: "the person said no; nothing was changed" };
    if (read() !== now) return { error: `${file()} changed while the person was asked; nothing was changed` };
    if (receipt.created) rmSync(file(), { force: true });
    else writePrivateFile(file(), readFileSync(backup, "utf8"));
    for (const name of [`${receipt.id}.json`, `${receipt.id}.receipt.json`]) rmSync(join(folder(), name), { force: true });
    return { reverted: receipt };
  }

  api.registerTool({
    name: "settings_change",
    label: "Change settings",
    description:
      "Change numaru settings the person allows on their screen: op edit with edits [{path, value}] of listed keys only (models, limits, sizes, comfort switches; never permissions, trust, guards or programs), each confirmed by the person, a copy kept, and a receipt; op revert takes a change back by its receipt id while the file is as the change left it. Use settings op check first.",
    exposure: "deferred",
    searchText: "change settings edit config revert undo setting value",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["op"],
      properties: {
        op: { type: "string", enum: ["edit", "revert"] },
        edits: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 200 }, value: {} } },
        },
        receipt: { type: "string", minLength: 1, maxLength: 80 },
      },
    },
    async execute(args, context) {
      if (args.op === "edit") return edit(Array.isArray(args.edits) ? (args.edits as { path: string; value?: unknown }[]) : [], context);
      if (args.op === "revert") {
        if (typeof args.receipt !== "string") return out({ error: "revert needs receipt: the id an edit answered" }, true);
        const done = await revert(args.receipt, context.ui);
        return done.error ? out({ error: done.error }, true) : out({ reverted: done.reverted!.id, restored: done.reverted!.changed.map((one) => ({ path: one.path, value: one.from })) });
      }
      return out({ error: "op is edit or revert" }, true);
    },
  });
  api.registerCommand("settings-revert", {
    description: "Take back the last settings change a tool made, or the one named: /settings-revert [receipt id].",
    async run(args, context) {
      const done = await revert(args.trim() || undefined, context.ui);
      if (done.error) context.ui.notify(done.error, "error");
      else context.ui.notify(`Taken back: ${done.reverted!.changed.map((one) => one.path).join(", ")}.`, "info");
    },
  });
}
