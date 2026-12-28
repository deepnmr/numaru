import { homedir } from "node:os";
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import type {
  Api,
  Context,
  FeatureModule,
  JsonSchema,
  Shared,
} from "./contract.ts";

interface Section {
  name: string;
  render: (context: Context, prompt?: string) => string;
}

/** Finds the engine's agent folder from the path of this layer's settings file, which lives below it. */
export function agentDirOf(api: Api): string {
  let current = dirname(api.settings.path());
  for (let depth = 0; depth < 6; depth++) {
    if (basename(current) === "agent") return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return join(homedir(), api.layer.product?.configDir ?? ".numaru", "agent");
}

/** Joins the prompt sections that have text, each under its own heading. */
export function renderSections(
  sections: readonly Section[],
  context: Context,
  onError: (name: string, error: unknown) => void,
  prompt?: string,
): string {
  const parts: string[] = [];
  for (const section of sections) {
    let text = "";
    try {
      text = section.render(context, prompt).trim();
    } catch (error) {
      onError(section.name, error);
    }
    if (text !== "") parts.push(`## ${section.name}\n${text}`);
  }
  return parts.join("\n\n");
}

/** The one settings schema of the layer: one object section per feature that declares settings. */
export function composeSettings(modules: readonly FeatureModule[]): {
  schema: JsonSchema;
  defaults: Record<string, unknown>;
} {
  const properties: Record<string, JsonSchema> = {};
  const defaults: Record<string, Record<string, unknown>> = {};
  for (const module of modules) {
    if (module.settings === undefined) continue;
    if (module.name in properties)
      throw new Error(`feature "${module.name}" is listed twice`);
    properties[module.name] = module.settings.schema;
    defaults[module.name] = module.settings.defaults;
  }
  properties.disabled = {
    type: "array",
    maxItems: 64,
    items: { type: "string", minLength: 1, maxLength: 40 },
  };
  properties.trustedWorkspaces = {
    type: "array",
    description: "작업 폴더의 실제 절대 경로와 정확히 일치하는 항목만 인정합니다. 심볼릭 링크 경로는 권한을 주지 않습니다.",
    maxItems: 1024,
    uniqueItems: true,
    items: {
      type: "string",
      minLength: 1,
      maxLength: 4096,
      pattern: "^(?:/|[A-Za-z]:[\\\\/])",
    },
  };
  return {
    schema: { type: "object", properties, additionalProperties: false },
    defaults: { ...defaults, disabled: [], trustedWorkspaces: [] },
  };
}

const warnedAboutAlias = new WeakSet<Api>();
const warnedAboutCwd = new WeakSet<Api>();

/** Only a literal match grants trust. Resolve other entries for guidance only. */
export function trustedWorkspace(api: Api, cwd: string): boolean {
  const paths = api.settings.get().trustedWorkspaces;
  if (!Array.isArray(paths) || !paths.length) return false;
  let root: string;
  try {
    root = realpathSync(cwd);
  } catch (error) {
    if (!warnedAboutCwd.has(api)) {
      warnedAboutCwd.add(api);
      const reason = error instanceof Error ? error.message : String(error);
      api.context().ui.notify(
        `작업 폴더 ${JSON.stringify(cwd)}의 실제 경로를 확인할 수 없어 신뢰하지 않습니다. ${JSON.stringify(reason)}`,
        "warning",
      );
    }
    return false;
  }
  if (paths.includes(root)) return true;
  if (warnedAboutAlias.has(api)) return false;
  for (const path of paths) {
    if (typeof path !== "string" || !isAbsolute(path)) continue;
    try {
      if (realpathSync(path) !== root) continue;
    } catch {
      continue;
    }
    warnedAboutAlias.add(api);
    api.context().ui.notify(
      `등록한 ${JSON.stringify(path)} 는 링크입니다. 실제 경로 ${JSON.stringify(root)} 를 등록하세요.`,
      "warning",
    );
    break;
  }
  return false;
}

/** Features the user may not turn off: the others rely on them. */
const alwaysOn: readonly string[] = ["waiting"];

/** Splits the modules by the `disabled` list of the settings and names the entries that match no feature. */
export function applyDisabled(
  modules: readonly FeatureModule[],
  disabled: unknown,
): { active: FeatureModule[]; off: string[]; unknown: string[] } {
  const wanted = Array.isArray(disabled)
    ? disabled.filter((name): name is string => typeof name === "string")
    : [];
  const off = modules
    .filter(
      (module) =>
        wanted.includes(module.name) && !alwaysOn.includes(module.name),
    )
    .map((module) => module.name);
  const unknown = wanted.filter((name) => !off.includes(name));
  return {
    active: modules.filter((module) => !off.includes(module.name)),
    off,
    unknown,
  };
}

/**
 * Defines the layer settings and sets up every feature in order. A process that runs only some of the features
 * names all of them as `known`, because the settings file it reads holds the sections of all.
 */
export function setupFeatures(
  api: Api,
  modules: readonly FeatureModule[],
  known: readonly FeatureModule[] = modules,
): Shared {
  const { schema, defaults } = composeSettings(known);
  api.settings.define(schema, defaults);
  const shared = createShared(api, defaults);
  const { active, off, unknown } = applyDisabled(
    modules,
    api.settings.get().disabled,
  );
  shared.provide("features", {
    active: () => active.map((module) => module.name),
    off: () => [...off],
    problems: () =>
      unknown.map((name) => ({
        key: "disabled",
        message: `"${name}" is not a feature that can be turned off`,
      })),
  });
  for (const module of active) module.setup(api, shared);
  return shared;
}

export function createShared(
  api: Api,
  defaults: Record<string, unknown> = {},
): Shared {
  const sections: Section[] = [];
  const services = new Map<string, object>();
  const agentDir = agentDirOf(api);

  api.on("before_agent_start", (event, context) => {
    const extra = renderSections(
      sections,
      context,
      (name, error) => {
        api.emit("prompt_section_failed", {
          section: name,
          error: String(error),
        });
      },
      event.prompt,
    );
    if (extra === "") return undefined;
    return {
      systemPrompt: `${event.systemPrompt}\n\n# ${api.layer.product?.displayName ?? api.layer.name}\n\n${extra}`,
    };
  });

  return {
    promptSection(name, render) {
      if (sections.some((section) => section.name === name))
        throw new Error(`prompt section "${name}" is already defined`);
      sections.push({ name, render });
    },
    provide(name, service) {
      if (services.has(name))
        throw new Error(`service "${name}" is already provided`);
      services.set(name, service);
    },
    hasService: (name) => services.has(name),
    service<T extends object>(name: string): T {
      const service = services.get(name);
      if (service === undefined)
        throw new Error(`service "${name}" is not provided`);
      return service as T;
    },
    settings<T extends object>(feature: string): T {
      const stored = api.settings.get()[feature];
      const section =
        typeof stored === "object" && stored !== null
          ? (stored as Record<string, unknown>)
          : {};
      const base = defaults[feature];
      return {
        ...(typeof base === "object" && base !== null ? base : {}),
        ...section,
      } as T;
    },
    configRoot: () => dirname(agentDir),
    agentDir: () => agentDir,
  };
}

/** Every provided service, for the API numaru publishes to the layers above it. */
export function publishedApi(
  shared: Shared,
  names: readonly string[],
  version: string,
): Record<string, unknown> {
  const published: Record<string, unknown> = { apiVersion: version };
  // A feature that is turned off provides no service; the published API then simply lacks that member.
  for (const name of names)
    if (shared.hasService(name)) published[name] = shared.service(name);
  return published;
}
