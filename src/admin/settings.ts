import type { Api, Context, FeatureModule, JsonSchema, Shared, ToolResult } from "../contract.ts";
import { textResult } from "../contract.ts";
import { isRecord } from "../core/private-files.ts";
import { schemaProblems } from "../core/schema.ts";
import { settingsOf } from "../core/settings.ts";
import type { FeaturesService, GuardService, ModelsService } from "../services.ts";
import { composeSettings } from "../shared.ts";

type Values = Record<string, unknown>;
const ops = ["status", "explain", "check", "swaps", "prompt"] as const;

/** The schema of a dotted key, or undefined when no feature declares it. */
function nodeOf(schema: JsonSchema, path: string[]): JsonSchema | undefined {
  let node: JsonSchema | undefined = schema;
  for (const key of path) {
    const properties = node?.properties as Record<string, JsonSchema> | undefined;
    node = properties && Object.hasOwn(properties, key) ? properties[key] : undefined;
  }
  return node;
}
const at = (value: unknown, path: string[]): unknown => path.reduce<unknown>((part, key) => (isRecord(part) ? part[key] : undefined), value);
/** `value` with `path` set to `next`; a `next` of undefined removes the key. Nothing is shared with `value`. */
function placed(value: Values, path: string[], next: unknown): Values {
  const [key, ...rest] = path;
  const copy = { ...value };
  if (rest.length === 0) {
    if (next === undefined) delete copy[key!];
    else copy[key!] = next;
  } else copy[key!] = placed(isRecord(copy[key!]) ? (copy[key!] as Values) : {}, rest, next);
  return copy;
}
/** Every leaf where the settings in use differ from the defaults, as dotted keys. */
function changed(used: unknown, base: unknown, prefix = ""): Record<string, unknown> {
  if (isRecord(used) && isRecord(base) && !Array.isArray(used))
    return Object.assign({}, ...Object.keys(used).map((key) => changed(used[key], base[key], prefix ? `${prefix}.${key}` : key)));
  return JSON.stringify(used) === JSON.stringify(base) ? {} : { [prefix]: used };
}

export interface PromptSize {
  chars: number;
  at: string;
}

/** The read-only look at numaru's settings, the model swaps of this session and the size of what goes to the model. */
export function settingsTool(api: Api, shared: Shared, modules: () => Promise<readonly FeatureModule[]>, prompt: () => PromptSize | undefined) {
  const hide = (value: unknown) => {
    const text = JSON.stringify(value, null, 1);
    return shared.hasService("guard") ? shared.service<GuardService>("guard").redact(text).text : text;
  };
  const out = (value: unknown, error = false): ToolResult => textResult(hide(value), undefined, error);
  const status = async () => {
    const { defaults } = composeSettings(await modules());
    const reader = settingsOf(api);
    const features = shared.hasService("features") ? shared.service<FeaturesService>("features") : undefined;
    const { found, kept } = reader.problems();
    return {
      file: api.settings.path(),
      engine: `${api.engine.displayName} ${api.engine.version}`,
      layer: api.layer.name,
      features: { active: features?.active() ?? [], off: features?.off() ?? [] },
      changed: changed(reader.get(), defaults),
      problems: [...found, ...(features?.problems() ?? []).map((p) => `${p.key}: ${p.message}`), ...models().map((p) => `${p.key}: ${p.message}`)],
      ...(kept ? { note: "the file has a newer change that is refused; the settings from before it stay in use" } : {}),
    };
  };
  const models = () => (shared.hasService("models") ? shared.service<ModelsService>("models").problems() : []);
  const explain = async (key: string) => {
    const { schema, defaults } = composeSettings(await modules());
    const path = key.split(".").filter(Boolean);
    const node = nodeOf(schema, path);
    if (!node || !path.length) {
      const near = Object.keys((nodeOf(schema, path.slice(0, -1)) ?? schema).properties ?? {});
      return out({ error: `no setting ${key}`, keys: near.map((name) => [...path.slice(0, -1), name].join(".")) }, true);
    }
    const stored = at(settingsOf(api).get(), path);
    const fallback = at(defaults, path);
    const facts = Object.fromEntries(["type", "enum", "minimum", "maximum", "minLength", "maxLength", "maxItems", "description"].filter((name) => node[name] !== undefined).map((name) => [name, node[name]]));
    return out({ key, value: stored ?? fallback ?? null, default: fallback ?? null, from: JSON.stringify(stored) === JSON.stringify(fallback) || stored === undefined ? "default" : "settings file", ...facts });
  };
  const check = async (edits: { path: string; value?: unknown }[]) => {
    const { schema } = composeSettings(await modules());
    const refused: string[] = [];
    let candidate: Values = {};
    try {
      candidate = api.settings.get();
    } catch (error) {
      refused.push(`the settings file cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const edit of edits) {
      const path = edit.path.split(".").filter(Boolean);
      if (!path.length || !nodeOf(schema, path)) refused.push(`${edit.path}: no such setting`);
      else candidate = placed(candidate, path, edit.value);
    }
    const problems = [...refused, ...schemaProblems(candidate, schema).map((problem) => problem.replace(/^\$\.?/, ""))];
    return out({ ok: problems.length === 0, problems, ...(edits.length ? { checked: edits.map((edit) => edit.path), note: "nothing was written" } : {}), warnings: models().map((p) => `${p.key}: ${p.message}`) });
  };
  const swaps = (context: Context) => {
    const records = context.session.entries.list("numaru:model-fallback").flatMap((entry) => {
      if (!isRecord(entry.data)) return [];
      const name = (model: unknown) => (isRecord(model) && typeof model.provider === "string" && typeof model.id === "string" ? `${model.provider}/${model.id}` : null);
      return [{ time: entry.timestamp, from: name(entry.data.from), to: name(entry.data.to), reason: String(entry.data.reason ?? "") }];
    });
    const turns: Record<string, number> = {};
    let first: string | null = null;
    for (const message of context.session.messages()) {
      if (message.role !== "assistant" || !message.model) continue;
      const name = `${message.model.provider}/${message.model.id}`;
      first ??= name;
      turns[name] = (turns[name] ?? 0) + 1;
    }
    const current = context.session.model.current();
    return out({ launchModel: first, currentModel: current ? `${current.provider}/${current.id}` : null, swaps: records, turnsPerModel: turns });
  };
  const size = (context: Context) => {
    const messages = context.session.messages();
    const chars = messages.reduce((sum, message) => sum + message.text.length, 0);
    const last = prompt();
    return out({
      systemPrompt: last ? { chars: last.chars, estimatedTokens: Math.ceil(last.chars / 4), measuredAt: last.at } : "not measured yet: it is measured when a turn starts",
      messages: { count: messages.length, chars, estimatedTokens: Math.ceil(chars / 4) },
      activeTools: context.session.activeTools().length,
      note: "tokens are estimated as characters / 4; the model's own count differs",
    });
  };
  api.registerTool({
    name: "settings",
    label: "Settings",
    description:
      "Read numaru's settings without changing them: status (file, changed values, problems), explain one dotted key, check the file or proposed edits against the schema (nothing is written), the model swaps of this session, and the size of the prompt.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["op"],
      properties: {
        op: { type: "string", enum: [...ops] },
        key: { type: "string", minLength: 1, maxLength: 200 },
        edits: {
          type: "array",
          maxItems: 50,
          items: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string", minLength: 1, maxLength: 200 }, value: {} } },
        },
      },
    },
    async execute(args, context) {
      switch (args.op) {
        case "status":
          return out(await status());
        case "explain":
          return typeof args.key === "string" ? explain(args.key) : out({ error: "explain needs key" }, true);
        case "check":
          return check(Array.isArray(args.edits) ? (args.edits as { path: string; value?: unknown }[]) : []);
        case "swaps":
          return swaps(context);
        case "prompt":
          return size(context);
        default:
          return out({ error: `op is one of ${ops.join(", ")}` }, true);
      }
    },
  });
}
