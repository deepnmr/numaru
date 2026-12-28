// A model profile is a named list of models for the main session, best first. The first one that is connected is used.
// Sub-agents are not concerned: they go by models.categories.
import type { Context, FeatureModule, ModelRef } from "../contract.ts";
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
  return providers.length === 0 ? known.filter(same) : providers.flatMap((provider) => known.filter((item) => item.provider === provider && same(item)));
}
const label = ({ providers, model }: Rung) => (providers.length === 1 ? `${providers[0]}/${model}` : model);

export function allProfiles(given: Settings["profiles"], known: readonly ModelRef[] = []): Record<string, Profile> {
  const all = new Map(Object.entries(builtIn));
  // An own profile replaces a built-in one of the same name as a whole.
  for (const [name, { title, models }] of Object.entries(given)) all.set(name, { title: title ?? all.get(name)?.title ?? name, models: models.map((text) => parseRung(text, known)) });
  return Object.fromEntries(all);
}

/** The level itself, else the next lower one the model supports, else its lowest. */
export function fittingLevel(wanted: string, supported: readonly string[]): string | undefined {
  const known = levels.filter((level) => supported.includes(level));
  return known.findLast((level) => levels.indexOf(level) <= levels.indexOf(wanted)) ?? known[0];
}

export type Resolution = { found: false; reason: string } | { found: true; name: string; title: string; caution: string | undefined; choices: { model: ModelRef; level: string | undefined; skipped: string[] }[] };

/** The models a profile name, `auto` or a literal `provider/model` leads to, best first. */
export function resolveProfile(active: string, given: Settings["profiles"], known: readonly ModelRef[]): Resolution {
  const all = allProfiles(given, known);
  if (active === "auto" && !Object.hasOwn(all, "auto")) {
    const tried = automatic.map((name) => resolveProfile(name, given, known));
    return tried.find((item) => item.found) ?? tried[0]!;
  }
  // A name with a slash is one certain model.
  const profile = active.includes("/") ? { title: active, caution: undefined, models: [parseRung(active, known)] } : Object.hasOwn(all, active) ? all[active] : undefined;
  if (!profile) return { found: false, reason: `profile "${active}" is not defined; there are: ${["auto", ...Object.keys(all)].join(", ")}` };
  if (profile.models.length === 0) return { found: false, reason: `profile "${active}" lists no models` };
  const skipped: string[] = [];
  const choices = profile.models.flatMap((item) => {
    const models = candidates(item, known);
    const before = [...skipped];
    if (models.length === 0) skipped.push(label(item));
    return models.map((model) => ({ model, level: item.level, skipped: before }));
  });
  return choices.length === 0
    ? { found: false, reason: `profile "${active}": none of its models is connected (${profile.models.map(label).join(", ")}). To use it, log in to one of their providers with /login in a terminal session, or start with --model` }
    : { found: true, name: active, title: profile.title, caution: profile.caution, choices };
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
      async function use(active: string, { session, ui }: Context): Promise<void> {
        const found = resolveProfile(active, settings().profiles, session.model.list());
        if (!found.found) {
          // Nobody asked for the default, so a computer without these models is no fault.
          ui.notify(`Model ${found.reason}. The model stays as it is.`, active === "auto" ? "info" : "warning");
          api.emit("model_profile", { profile: active, model: null, reason: found.reason });
          return;
        }
        const refused: string[] = [];
        for (const { model, level, skipped } of found.choices) {
          const name = `${model.provider}/${model.id}`;
          try {
            await session.model.set(model);
          } catch {
            refused.push(name);
            continue;
          }
          const left = [...skipped, ...refused];
          const used = level && fittingLevel(level, session.thinking.list());
          if (used) session.thinking.set(used);
          const hint = used ? `, thinking ${used}${used === level ? "" : ` (${level} is not supported)`}` : "";
          ui.notify(`Model profile ${found.title}: ${name}${left.length > 0 ? ` (not connected: ${left.join(", ")})` : ""}${hint}.${found.caution ? ` ${found.caution}` : ""}`);
          api.emit("model_profile", { profile: found.name, model: name, level: used ?? null, skipped: left });
          return;
        }
        ui.notify(`Model profile ${found.title}: no login works for ${refused.join(", ")}. The model stays as it is.`, "warning");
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
          if (name !== "") return use(name, context);
          const { active, profiles } = settings();
          const known = context.session.model.list();
          const rows = Object.entries(allProfiles(profiles, known)).map(([id, { title }]) => {
            const found = resolveProfile(id, profiles, known);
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
