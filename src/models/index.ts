import type { FeatureModule, ModelRef } from "../contract.ts";
import type { ChainModel, ModelsService } from "../services.ts";
import { isRecord } from "../core/private-files.ts";
import { excludedBy } from "./exclude.ts";
import { blockReason, limitScope, signedOut } from "./fallback.ts";
import { newestOfFamily } from "./family.ts";
import { parseEntry } from "./parse.ts";

interface Settings {
  categories: Record<string, unknown>;
  descriptions: Record<string, string>;
  mainFallback: unknown[];
  strictModel: boolean;
  exclude: string[];
}
/** What each built-in category is for, as the model that delegates reads it. */
export const categoryNotes: Record<string, string> = {
  default: "work of ordinary size and difficulty; the choice when no other category clearly fits",
  quick: "a small change whose way is clear: a few lines or one file, a rename, a lookup; nothing to design",
  deep: "one change whose mechanism must be understood before it is edited: a subtle defect, a hard algorithm, a refactor across a tangled part",
  plan: "turning a goal into ordered steps with checks; reads, does not edit",
  review: "judging finished work against named criteria, with a verdict and the evidence for it",
  explore: "finding things out in code, documents and the web, and reporting them with sources",
};
export const categoryChoice =
  "Choosing a category: take the one whose description fits the work, not the one that sounds strongest. quick only when the way is clear; deep only when a mechanism must be understood first; plan, review and explore do not edit. When unsure, take default.";
const categoryDefaults = Object.fromEntries(Object.keys(categoryNotes).map((name) => [name, []]));
const listSchema = { type: "array", items: { type: "string", minLength: 3 } };
const listHelp = "provider/model, best first.";

export const models: FeatureModule = {
  name: "models",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        categories: {
          type: "object",
          additionalProperties: listSchema,
          description: `${listHelp} A level behind a colon (provider/model:high) is used by graph nodes and team members; helpers of the task tool think as the engine is set`,
        },
        mainFallback: { ...listSchema, description: `${listHelp} A level behind a colon is left out` },
        descriptions: {
          type: "object",
          additionalProperties: { type: "string", minLength: 1, maxLength: 300 },
          description: "What a category is for, by name, as the model that delegates reads it; replaces the built-in text",
        },
        strictModel: { type: "boolean" },
        exclude: {
          type: "array",
          maxItems: 200,
          items: { type: "string", minLength: 1, maxLength: 300 },
          description: "Models that are never used, by model profiles or categories: provider/model or a model of any provider, * for any run of characters, case ignored",
        },
        sync: {
          type: "object",
          additionalProperties: false,
          properties: {
            auto: { type: "boolean" },
            maxAgeHours: { type: "number", minimum: 0 },
            command: { type: "string", minLength: 1 },
            approvedHosts: {
              type: "array",
              items: { type: "string", pattern: "^https://[^/]+$" },
            },
          },
        },
      },
    },
    defaults: {
      categories: categoryDefaults,
      descriptions: {},
      mainFallback: [],
      strictModel: false,
      exclude: [],
      sync: { auto: true, maxAgeHours: 12, command: "ocx" },
    },
  },
  setup(api, shared) {
    const settings = () => shared.settings<Settings>("models");
    const categories = () => ({
      ...categoryDefaults,
      ...(isRecord(settings().categories) ? settings().categories : {}),
    });
    let known: ModelRef[] = [];
    /** The engine has no context any more while a session closes, and work that starts then still asks for its models. */
    const listed = () => {
      try {
        known = api.context().session.model.list();
      } catch {
        // The list of before stands.
      }
      return known;
    };
    api.on("session_start", (_event, context) => {
      known = context.session.model.list();
      return undefined;
    });
    const stage = (model: ChainModel, known: readonly ModelRef[]) => {
      const { exclude } = settings();
      const offered = known.filter(({ provider, id }) => provider === model.provider && excludedBy(`${provider}/${id}`, exclude) === undefined);
      const newest = newestOfFamily(model.id, offered);
      return newest ? { ...model, id: newest.id } : model;
    };
    const service: ModelsService = {
      chain(category) {
        const configured = categories();
        const list: unknown = Object.hasOwn(configured, category)
          ? configured[category]
          : configured.default;
        if (!Array.isArray(list) || list.length === 0) return [];
        const names = listed();
        const { exclude } = settings();
        return list
          .map((value) => parseEntry(value, names))
          .filter((model): model is ChainModel => model !== undefined && excludedBy(`${model.provider}/${model.id}`, exclude) === undefined)
          .map((model) => stage(model, names));
      },
      categories: () => Object.keys(categories()),
      blockReason,
      signedOut,
      limitScope,
      excluded: ({ provider, id }) => excludedBy(`${provider}/${id}`, settings().exclude),
      strict: () => settings().strictModel === true,
      problems(known) {
        const problems: { key: string; message: string }[] = [];
        const check = (key: string, list: unknown) => {
          if (!Array.isArray(list)) {
            problems.push({ key, message: "Expected a model list." });
            return;
          }
          list.forEach((value: unknown, index) => {
            const entry = parseEntry(value, known);
            const model = entry && known && key !== "models.mainFallback" ? stage(entry, known) : entry;
            if (
              model === undefined ||
              !(known ?? [model]).some(
                (item) =>
                  item.provider === model.provider && item.id === model.id,
              )
            )
              problems.push({
                key: `${key}[${index}]`,
                message:
                  model === undefined
                    ? `${JSON.stringify(value)} is ignored because it names no provider; write it as provider/model (for example anthropic/${String(value)})`
                    : `Unknown model: ${String(value)}`,
              });
          });
        };
        for (const [name, list] of Object.entries(categories()))
          check(`models.categories.${name}`, list);
        check("models.mainFallback", settings().mainFallback);
        return problems;
      },
    };
    shared.provide("models", service);
    api.registerCommand("models", {
      description: "Show model chains and main fallback models.",
      run(_args, context) {
        context.ui.notify(
          [
            ...service.categories().map(
              (name) =>
                `${name}: ${
                  service
                    .chain(name)
                    .map(({ provider, id, level }) => `${provider}/${id}${level ? `:${level}` : ""}`)
                    .join(" -> ") || "session model"
                }`,
            ),
            `main fallback: ${settings().mainFallback.join(" -> ") || "none"}`,
          ].join("\n"),
        );
      },
    });
    api.on("model_fallback", (event, context) => {
      context.ui.notify(
        `Model fallback: ${event.from.provider}/${event.from.id} -> ${event.to.provider}/${event.to.id} (${event.reason})`,
        "warning",
      );
      context.session.entries.append("numaru:model-fallback", {
        from: event.from,
        to: event.to,
        reason: event.reason,
      });
      return undefined;
    });
  },
};
