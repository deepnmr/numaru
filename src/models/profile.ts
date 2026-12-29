// A model profile is a named list of models for the main session, best first. The first one that is connected is used.
// Sub-agents are not concerned: they go by models.categories.
import type { Context, FeatureModule, ModelRef } from "../contract.ts";
import { declaredModels, type Declared } from "./declared.ts";
import { excludedBy } from "./exclude.ts";
import { newestOfFamily } from "./family.ts";
import { levels, splitEndings } from "./parse.ts";

export interface Rung {
  /** Only these providers, in this order; empty takes any. */
  providers: readonly string[];
  model: string;
  level: string | undefined;
}
export interface Profile {
  title: string;
  /** Said whenever the profile is used. */
  caution?: string;
  models: Rung[];
  /** Written by the person: its lines mean exactly the providers they name. */
  own?: true;
}
interface Settings {
  active: string;
  profiles: Record<string, { title?: string; models: string[] }>;
}

/** opencodex serves the models of the user's own subscriptions, so it stands behind the providers themselves. */
const own = ["opencodex"];
const claude = ["anthropic", "github-copilot", "opencode", ...own];
const kimi = ["kimi-coding", "moonshotai", "opencode-go", ...own];
const gpt = ["openai-codex", "openai", "github-copilot", "opencode", ...own];
const gptOnly = ["openai-codex", "openai", ...own];
const astra = ["openai-codex", "openai", "opencode", ...own];
const caution = "Made for one hard task, not for writing or everyday work.";
const rung = (providers: readonly string[], model: string, level: string): Rung => ({ providers, model, level });

export const builtIn: Readonly<Record<string, Profile>> = {
  "daily-normal": {
    title: "Daily · Normal",
    models: [rung(claude, "claude-opus-5-6", "medium"), rung(claude, "claude-fable-5-2", "medium"), rung(kimi, "kimi-k3.1-pro", "max")],
  },
  "daily-heavy": {
    title: "Daily · Heavy",
    models: [rung(claude, "claude-opus-5-6", "xhigh"), rung(claude, "claude-fable-5-2", "high"), rung(claude, "claude-fable-5-1", "xhigh")],
  },
  "geeky-normal": {
    title: "Obsessive · Normal",
    caution,
    models: [
      rung(astra, "gpt-6.3-astra", "medium"),
      rung(astra, "gpt-6.2-astra", "medium"),
      rung(gptOnly, "gpt-6.2-sol-fast", "medium"),
      rung(gptOnly, "gpt-6.2-sol", "medium"),
      rung(gptOnly, "gpt-6.1-sol-fast", "medium"),
      rung(gpt, "gpt-6.1-sol", "medium"),
      rung(gpt, "gpt-5.6-sol", "medium"),
    ],
  },
  "geeky-heavy": { title: "Obsessive · Heavy", caution, models: [rung(astra, "gpt-6.3-astra", "high"), rung(astra, "gpt-6.2-astra", "high")] },
};
/** `auto` takes the first of these that has a connected model. */
export const automatic = Object.keys(builtIn);

/** `provider/model`, or a model of any provider; either may end with `:level`. A name among `known` is taken as it stands. */
export function parseRung(text: string, known: readonly ModelRef[] = []): Rung {
  const whole = known.some(({ provider, id }) => text === id || text === `${provider}/${id}`);
  const { name, level } = whole ? { name: text, level: undefined } : splitEndings(text);
  const slash = name.indexOf("/");
  return slash > 0 && slash < name.length - 1
    ? { providers: [name.slice(0, slash)], model: name.slice(slash + 1), level }
    : { providers: [], model: name, level };
}

/** Providers spell one model in several ways: 5.5 and 5-5, with the maker in front or a date behind. */
const plain = (id: string) => id.toLowerCase().replaceAll(".", "-").replace(/-\d{8}$/, "");
/** Kimi Code leaves its own name out: k3 is kimi-k3. */
const fullName = ({ provider, id }: ModelRef) => (provider === "kimi-coding" && !id.startsWith("kimi-") ? `kimi-${id}` : id);
function candidates({ providers, model }: Rung, known: readonly ModelRef[]): ModelRef[] {
  const wanted = plain(model);
  const same = (item: ModelRef) =>
    [item.id, fullName(item)].some((id) => plain(id) === wanted) || (!model.includes("/") && plain(item.id.slice(item.id.lastIndexOf("/") + 1)) === wanted);
  // Per provider the newest member of the family first; a model without a provider takes no copy a gateway republished.
  const on = (offered: readonly ModelRef[], literal: readonly ModelRef[]) => {
    const newest = newestOfFamily(model, offered);
    return newest ? [newest, ...literal.filter((item) => item !== newest)] : [...literal];
  };
  return providers.length === 0
    ? on(known.filter((item) => !item.id.includes("/")), known.filter(same))
    : providers.flatMap((provider) => {
        const offered = known.filter((item) => item.provider === provider);
        return on(offered, offered.filter(same));
      });
}
/** A line of a built-in profile goes on to the providers the person declared, but only on the id it names. */
function matches(item: Rung, known: readonly ModelRef[], declared: readonly Declared[], own: boolean): ModelRef[] {
  const listed = candidates(item, known);
  if (own) return listed;
  const extra = declared
    .filter(({ provider, ids }) => !item.providers.includes(provider) && ids.includes(item.model))
    .flatMap(({ provider }) => known.filter((model) => model.provider === provider && model.id === item.model));
  return [...listed, ...extra.filter((model) => !listed.includes(model))];
}
const label = ({ providers, model }: Rung) => (providers.length === 1 ? `${providers[0]}/${model}` : model);

export function allProfiles(given: Settings["profiles"], known: readonly ModelRef[] = []): Record<string, Profile> {
  const all = new Map(Object.entries(builtIn));
  // An own profile replaces a built-in one of the same name as a whole.
  for (const [name, { title, models }] of Object.entries(given)) all.set(name, { title: title ?? all.get(name)?.title ?? name, models: models.map((text) => parseRung(text, known)), own: true });
  return Object.fromEntries(all);
}

/** The level itself, else the next lower one the model supports, else its lowest. */
export function fittingLevel(wanted: string, supported: readonly string[]): string | undefined {
  const known = levels.filter((level) => supported.includes(level));
  return known.findLast((level) => levels.indexOf(level) <= levels.indexOf(wanted)) ?? known[0];
}

export type Resolution = { found: false; reason: string } | { found: true; name: string; title: string; caution: string | undefined; choices: { model: ModelRef; level: string | undefined; skipped: string[] }[] };

/** The models a profile name, `auto` or a literal `provider/model` leads to, best first. */
export function resolveProfile(active: string, given: Settings["profiles"], known: readonly ModelRef[], declared: readonly Declared[] = []): Resolution {
  const all = allProfiles(given, known);
  if (active === "auto" && !Object.hasOwn(all, "auto")) {
    const tried = automatic.map((name) => resolveProfile(name, given, known, declared));
    return tried.find((item) => item.found) ?? tried[0]!;
  }
  const profile = pick(active, all, known);
  if (!profile) return { found: false, reason: `profile "${active}" is not defined; there are: ${["auto", ...Object.keys(all)].join(", ")}` };
  if (profile.models.length === 0) return { found: false, reason: `profile "${active}" lists no models` };
  const skipped: string[] = [];
  const choices = profile.models.flatMap((item) => {
    const models = matches(item, known, declared, profile.own === true);
    const before = [...skipped];
    if (models.length === 0) skipped.push(label(item));
    return models.map((model) => ({ model, level: item.level, skipped: before }));
  });
  return choices.length === 0
    ? { found: false, reason: `profile "${active}": none of its models is connected (${profile.models.map(label).join(", ")}). To use it, log in to one of their providers with /login in a terminal session, or start with --model` }
    : { found: true, name: active, title: profile.title, caution: profile.caution, choices };
}

/** A name with a slash is one certain model; else a profile of that name. */
function pick(active: string, all: Record<string, Profile>, known: readonly ModelRef[]): Profile | undefined {
  if (active.includes("/")) return { title: active, models: [parseRung(active, known)], own: true };
  return Object.hasOwn(all, active) ? all[active] : undefined;
}

export type RungState = "applied" | "excluded" | "no-login" | "not-reached";
export interface RungView {
  model: string;
  state: RungState;
  excludedBy?: string;
}
export interface Offer {
  /** Every model of the engine; the excluded ones are left out here. */
  known: readonly ModelRef[];
  exclude?: readonly string[];
  declared?: readonly Declared[];
}

/** What became of each line of a profile: the one in use, excluded ones, those before it without a working login, those after it. */
export function describeRungs(active: string, given: Settings["profiles"], { known, exclude = [], declared = [] }: Offer, applied: ModelRef | undefined): RungView[] {
  const offered = known.filter((model) => excludedBy(`${model.provider}/${model.id}`, exclude) === undefined);
  const profile = pick(active, allProfiles(given, offered), offered);
  const models = profile?.models ?? [];
  const at = applied ? models.findIndex((item) => matches(item, offered, declared, profile?.own === true).some((model) => model.provider === applied.provider && model.id === applied.id)) : -1;
  return models.map((item, index): RungView => {
    if (index === at) return { model: `${applied!.provider}/${applied!.id}`, state: "applied" };
    const by = excludedBy(label(item), exclude);
    if (by !== undefined) return { model: label(item), state: "excluded", excludedBy: by };
    return { model: label(item), state: at !== -1 && index > at ? "not-reached" : "no-login" };
  });
}
const table = (rows: readonly RungView[]) => rows.map(({ model, state, excludedBy: by }) => `  ${state.padEnd(11)} ${model}${by ? ` (exclude: ${by})` : ""}`);

/** The engine's words for a provider without any login; a login that could not be checked fails otherwise. */
const noLogin = (error: unknown) =>
  (error as { code?: unknown } | undefined)?.code === "LAYER_MODEL_NOT_FOUND" || /\bno api key for\b|has no credentials|^no model /i.test(error instanceof Error ? error.message : String(error));

/**
 * Sets a model: undefined when it took, "" when the provider has no login, else why its login could not be checked. The
 * engine does not refresh a login here and does not mark a check that failed for a moment, so such a failure gets one
 * more try before the profile goes on.
 */
export async function settled(set: () => Promise<void>, pauseMs = 500): Promise<string | undefined> {
  for (let attempt = 0; ; attempt++)
    try {
      await set();
      return undefined;
    } catch (error) {
      if (noLogin(error)) return "";
      if (attempt > 0) return (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);
      await new Promise((done) => setTimeout(done, pauseMs));
    }
}

/** True when the command line itself names a model. */
export function namesModel(argv: readonly string[]): boolean {
  const end = argv.indexOf("--");
  return argv.slice(2, end < 0 ? undefined : end).some((arg) => /^--(?:model|models|provider)(?:=|$)/.test(arg));
}

export function createProfile(argv: () => readonly string[] = () => process.argv): FeatureModule {
  return {
    name: "profile",
    settings: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          active: { type: "string", maxLength: 300, description: `Model for new sessions without a screen: ${["auto", ...automatic].join(", ")}, an own profile, or provider/model. Empty leaves the model alone` },
          profiles: {
            type: "object",
            description: 'Own profiles: {name: {title, models: ["provider/model:level", ...]}}; the name of a built-in one replaces it',
            additionalProperties: {
              type: "object",
              additionalProperties: false,
              required: ["models"],
              properties: { title: { type: "string", minLength: 1, maxLength: 80 }, models: { type: "array", maxItems: 32, items: { type: "string", minLength: 1, maxLength: 300 } } },
            },
          },
        },
      },
      defaults: { active: "auto", profiles: {} },
    },
    setup(api, shared) {
      const settings = () => shared.settings<Settings>("profile");
      const offer = (known: readonly ModelRef[]): Required<Offer> => ({ known, exclude: shared.settings<{ exclude?: string[] }>("models").exclude ?? [], declared: declaredModels(shared.agentDir()) });
      const usable = ({ known, exclude }: Offer) => known.filter((model) => excludedBy(`${model.provider}/${model.id}`, exclude) === undefined);
      /** With `detailed` the notice also lists every line of the profile and what became of it. */
      async function use(active: string, { session, ui }: Context, detailed = false): Promise<void> {
        const offered = offer(session.model.list());
        const found = resolveProfile(active, settings().profiles, usable(offered), offered.declared);
        if (!found.found) {
          // Nobody asked for the default, so a computer without these models is no fault.
          const rows = detailed ? table(describeRungs(active, settings().profiles, offered, undefined)) : [];
          ui.notify([`Model ${found.reason}. The model stays as it is.`, ...rows].join("\n"), active === "auto" ? "info" : "warning");
          api.emit("model_profile", { profile: active, model: null, reason: found.reason });
          return;
        }
        const refused: string[] = [];
        const unsure: string[] = [];
        for (const { model, level, skipped } of found.choices) {
          const name = `${model.provider}/${model.id}`;
          const problem = await settled(() => session.model.set(model));
          if (problem !== undefined) {
            refused.push(name);
            if (problem !== "") unsure.push(`${name} (${problem})`);
            continue;
          }
          const left = [...skipped, ...refused];
          const used = level && fittingLevel(level, session.thinking.list());
          if (used) session.thinking.set(used);
          const hint = used ? `, thinking ${used}${used === level ? "" : ` (${level} is not supported)`}` : "";
          const rows = detailed ? table(describeRungs(found.name, settings().profiles, offered, model)) : [];
          ui.notify([`Model profile ${found.title}: ${name}${left.length > 0 ? ` (not connected: ${left.join(", ")})` : ""}${hint}.${found.caution ? ` ${found.caution}` : ""}`, ...rows].join("\n"));
          api.emit("model_profile", { profile: found.name, model: name, level: used ?? null, skipped: left });
          return;
        }
        const rows = detailed ? table(describeRungs(found.name, settings().profiles, offered, undefined)) : [];
        const doubt = unsure.length > 0 ? ` The login could not be checked for ${unsure.join(", ")}; that may pass, and the next start tries again.` : "";
        ui.notify([`Model profile ${found.title}: no login works for ${refused.join(", ")}.${doubt} The model stays as it is.`, ...rows].join("\n"), "warning");
        api.emit("model_profile", { profile: found.name, model: null, skipped: refused });
      }
      api.on("session_start", async ({ reason }, context) => {
        const active = settings().active.trim();
        // In a terminal the user sees and picks the model; a conversation that goes on keeps the one it had.
        if (active === "" || context.mode === "tui" || (reason !== "startup" && reason !== "new")) return;
        if (namesModel(argv()) || context.session.messages().length > 0) return;
        await use(active, context);
      });
      api.registerCommand("profile", {
        description: "List the model profiles, or use one for this session: /profile <name or provider/model>.",
        async run(args, context) {
          const name = args.trim();
          if (name !== "") return use(name, context, true);
          const { active, profiles } = settings();
          const offered = offer(context.session.model.list());
          const known = usable(offered);
          const rows = Object.entries(allProfiles(profiles, known)).map(([id, { title }]) => {
            const found = resolveProfile(id, profiles, known, offered.declared);
            const first = found.found ? found.choices[0]!.model : undefined;
            return `${id === active ? "* " : ""}${id} (${title}): ${first ? `${first.provider}/${first.id}` : "nothing connected"}`;
          });
          context.ui.notify([...rows, `New sessions without a screen start with: ${active || "the model of the engine"} (setting profile.active)`].join("\n"));
        },
      });
    },
  };
}
export const profile: FeatureModule = createProfile();
