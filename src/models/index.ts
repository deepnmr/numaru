import type { FeatureModule, ModelRef } from "../contract.ts";
import type { ModelsService } from "../services.ts";
import { isRecord } from "../core/private-files.ts";
import { blockReason } from "./fallback.ts";
import { parseModel } from "./parse.ts";

interface Settings {
  categories: Record<string, unknown>;
  mainFallback: unknown[];
  strictModel: boolean;
}
const categoryDefaults = Object.fromEntries(
  ["default", "quick", "deep", "plan", "review", "explore"].map((name) => [
    name,
    [],
  ]),
);
const listSchema = { type: "array", items: { type: "string", minLength: 3 } };

export const models: FeatureModule = {
  name: "models",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        categories: { type: "object", additionalProperties: listSchema },
        mainFallback: listSchema,
        strictModel: { type: "boolean" },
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
      mainFallback: [],
      strictModel: false,
      sync: { auto: true, maxAgeHours: 12, command: "ocx" },
    },
  },
  setup(api, shared) {
    const settings = () => shared.settings<Settings>("models");
    const categories = () => ({
      ...categoryDefaults,
      ...(isRecord(settings().categories) ? settings().categories : {}),
    });
    const service: ModelsService = {
      chain(category) {
        const configured = categories();
        const list: unknown = Object.hasOwn(configured, category)
          ? configured[category]
          : configured.default;
        return Array.isArray(list)
          ? list
              .map(parseModel)
              .filter((model): model is ModelRef => model !== undefined)
          : [];
      },
      categories: () => Object.keys(categories()),
      blockReason,
      strict: () => settings().strictModel === true,
      problems(known) {
        const problems: { key: string; message: string }[] = [];
        const check = (key: string, list: unknown) => {
          if (!Array.isArray(list)) {
            problems.push({ key, message: "Expected a model list." });
            return;
          }
          list.forEach((value: unknown, index) => {
            const model = parseModel(value);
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
                    .map((model) => `${model.provider}/${model.id}`)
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
