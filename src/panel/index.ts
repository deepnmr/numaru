// The panel: what the session is doing, above the editor. Reading it never holds the session up.
import { homedir } from "node:os";
import { join } from "node:path";
import type { Context, Entry, FeatureModule, Usage } from "../contract.ts";
import { isRecord, readJsonFile } from "../core/private-files.ts";
import type { DelegateService, Goal, GoalService, KibitzerStateService, MemoryStateService, WorkerRecord, WorkersService } from "../services.ts";
import { findRoot, readDiff, readState, type GitState } from "./git.ts";
import { active, fileLabel, layout, sectionNames, type Facts, type Helper, type Row, type RunState, type SectionName, type Unchecked } from "./sections.ts";
import { clean, duration, wrapText } from "./text.ts";
import { createUsage, type UsageFetch } from "./usage.ts";
import { show } from "./view.ts";

const widget = "panel";
const viewer = "panel-view";
const flag = "side-panel";
const maxHelpers = 12;
const maxTools = 24;
const gitFloorMs = 2000;
const memoryFloorMs = 5000;
const tickMs = 1000;
const textWidth = 76;

interface Settings {
  enabled: boolean;
  width: string;
  minColumns: number;
  usagePollSeconds: number;
  sections: Partial<Record<SectionName, boolean>>;
}
const defaults: Settings = {
  enabled: false,
  width: "26%",
  minColumns: 120,
  usagePollSeconds: 150,
  sections: { session: true, goal: true, context: true, usage: false, agents: true, tools: true, files: true, memory: true },
};

/**
 * Tokens of the answers since the goal was set, until it was closed, without those the cache read or wrote. Undefined when
 * the engine gave no counts.
 */
export function goalTokens(goal: Goal, marks: readonly Entry[], answers: readonly Entry[]): number | undefined {
  const start = Date.parse(goal.createdAt);
  const closed = marks.find(({ data }) => isRecord(data) && isRecord(data.goal) && data.goal.createdAt === goal.createdAt && data.goal.state !== "active");
  const end = closed ? Date.parse(closed.timestamp) : Infinity;
  let sum: number | undefined;
  for (const { data, timestamp } of answers) {
    const at = Date.parse(timestamp);
    if (at >= start && at <= end && isRecord(data) && typeof data.input === "number" && typeof data.output === "number") sum = (sum ?? 0) + data.input + data.output;
  }
  return sum;
}
const why: Record<string, string> = {
  "no-check": "no check ran before it",
  "last-check-failed": "the last check of its kind failed",
  "stale-after-edit": "code changed after the last passing check",
};
/** What the claims feature finds unsupported now, as far as it tells. */
function uncheckedOf(found: unknown): Unchecked[] {
  if (!Array.isArray(found)) return [];
  return found.flatMap((verdict: unknown) =>
    isRecord(verdict) && isRecord(verdict.claim) && typeof verdict.claim.sentence === "string"
      ? [{ sentence: verdict.claim.sentence, reason: typeof verdict.reason === "string" ? (why[verdict.reason] ?? verdict.reason) : undefined }]
      : [],
  );
}

const lastLine = (text: string) => clean(text.trimEnd().split("\n").at(-1) ?? "").trim();
const states = ["queued", "running", "completed", "failed", "cancelled", "interrupted"];

/** The sub-agents of a session from the records its tasks leave in it, oldest first. */
export function helpersFrom(entries: readonly { data: unknown; timestamp: string }[]): Map<string, Helper> {
  const helpers = new Map<string, Helper>();
  for (const { data, timestamp } of entries) {
    if (!isRecord(data) || typeof data.id !== "string" || !states.includes(String(data.state))) continue;
    const state = data.state as Helper["state"];
    const at = Date.parse(timestamp);
    const before = helpers.get(data.id);
    helpers.set(data.id, {
      id: data.id,
      name: clean(typeof data.name === "string" ? data.name : String(data.title)),
      state,
      startedAt: before && before.state !== "queued" ? before.startedAt : at,
      finishedAt: state === "queued" || state === "running" ? undefined : (before?.finishedAt ?? at),
      model: isRecord(data.answered) ? `${String(data.answered.provider)}/${String(data.answered.id)}` : undefined,
    });
  }
  return helpers;
}
/** At most twelve: the ones that ended first go, one at work never does. */
export function visible(helpers: readonly Helper[]): Helper[] {
  const over = helpers.filter((helper) => !active(helper)).sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
  const gone = new Set(over.slice(0, Math.max(0, helpers.length - maxHelpers)));
  return helpers.filter((helper) => !gone.has(helper)).sort((a, b) => a.startedAt - b.startedAt);
}

function detailOf(args: unknown): string {
  if (!isRecord(args)) return "";
  const found = ["file_path", "path", "command", "pattern", "query", "url"].map((key) => args[key]).find((value) => typeof value === "string" && value !== "");
  return typeof found === "string" ? clean(found.slice(0, 500)) : "";
}

interface Live {
  context: Context;
  settings: Settings;
  startedAt: number;
  totals: Facts["totals"];
  tokens: number | undefined;
  tools: { name: string; detail: string }[];
  helpers: Helper[];
  root: Promise<string | undefined>;
  git: GitState | undefined;
  gitAt: number;
  memory: Facts["memory"];
  memoryAt: number;
  window: { model: string; size: number | undefined } | undefined;
  usage: ReturnType<typeof createUsage> | undefined;
  redraw: ReturnType<typeof setTimeout> | undefined;
  tick: ReturnType<typeof setInterval> | undefined;
  /** Something is being read in the place of the panel. */
  aside: boolean;
}

/** The network is replaced only in tests. */
export function createPanel(fetcher?: UsageFetch): FeatureModule {
  return {
    name: "panel",
    settings: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          enabled: { type: "boolean", description: "Show the panel above the editor; --side-panel does it for one run" },
          width: {
            type: "string",
            pattern: "^(?:(?:1\\d|[2-4]\\d|50)%|(?:2[4-9]|[3-9]\\d|1[0-5]\\d|160))$",
            description: "Width of one column of the panel, in percent of the screen (10% to 50%) or in characters; held between 32 and 80",
          },
          minColumns: { type: "integer", minimum: 60, maximum: 400, description: "A narrower screen gets one column over its whole width" },
          usagePollSeconds: { type: "integer", minimum: 60, maximum: 3600, description: "Time between two looks at the subscription, for all sessions together" },
          sections: {
            type: "object",
            additionalProperties: false,
            properties: Object.fromEntries(
              sectionNames.map((name) => [
                name,
                { type: "boolean", ...(name === "usage" ? { description: "Reads the stored login of Claude or ChatGPT and asks the vendor how much of the subscription is used" } : {}) },
              ]),
            ),
          },
        },
      },
      defaults: { ...defaults },
    },
    setup(api, shared) {
      api.registerFlag(flag, { type: "boolean", description: "Show the panel for this run. The setting panel.enabled does it for good." });
      let live: Live | undefined;
      const service = <T extends object>(name: string) => (shared.hasService(name) ? shared.service<T>(name) : undefined);
      const workers = new Map<string, WorkerRecord>();

      function quietly(run: () => void): void {
        try {
          run();
        } catch (error) {
          api.emit("panel_failed", { error: error instanceof Error ? error.message : String(error) });
        }
      }
      /** The engine does not tell a layer how much fits into a model. It is known for the models the user has set up. */
      function windowOf(now: Live, provider: string, id: string): number | undefined {
        const model = `${provider}/${id}`;
        if (now.window?.model !== model) {
          let size: number | undefined;
          try {
            const file = readJsonFile(join(shared.agentDir(), "models.json"));
            const own = isRecord(file) && isRecord(file.providers) ? file.providers[provider] : undefined;
            const found: unknown = isRecord(own) && Array.isArray(own.models) ? own.models.find((item) => isRecord(item) && item.id === id) : undefined;
            if (isRecord(found) && typeof found.contextWindow === "number") size = found.contextWindow;
          } catch {
            // Without the size the section shows the tokens alone.
          }
          now.window = { model, size };
        }
        return now.window.size;
      }
      function facts(now: Live): Facts {
        const model = now.context.session.model.current();
        const goal = service<GoalService>("goal");
        const current = goal?.current();
        return {
          now: Date.now(),
          startedAt: now.startedAt,
          cwd: now.context.cwd,
          home: homedir(),
          model: model?.id,
          totals: now.totals,
          context: now.tokens,
          window: model && windowOf(now, model.provider, model.id),
          goal:
            goal && current
              ? {
                  goal: current,
                  ...goal.progress(),
                  tokens: goalTokens(current, now.context.session.entries.list("numaru:goal"), now.context.session.entries.list("numaru:usage")),
                  run: service<{ current(): RunState | undefined }>("ulwRun")?.current(),
                }
              : undefined,
          unchecked: uncheckedOf(service<{ flagged(): unknown }>("claims")?.flagged()),
          helpers: now.helpers,
          tools: now.tools,
          git: now.git,
          memory: now.memory,
          kibitzer: service<KibitzerStateService>("kibitzerState")?.current(),
          usage: now.usage?.entries(),
        };
      }
      function render(now: Live): void {
        if (now.aside) return;
        const drawn = facts(now);
        const { sections, width, minColumns } = now.settings;
        now.context.ui.setWidget(widget, (screen) =>
          layout({ ...drawn, now: Date.now() }, { sections, width, minColumns }, screen, Math.max(6, Math.floor((process.stdout.rows || 24) / 2))),
        );
      }
      /** Many events come at once; they share one drawing. */
      function draw(): void {
        const now = live;
        if (!now || now.redraw) return;
        now.redraw = setTimeout(() => {
          now.redraw = undefined;
          if (now === live) quietly(() => render(now));
        }, 50);
        now.redraw.unref();
      }

      function readHelpers(now: Live): void {
        if (!now.settings.sections.agents) return;
        const tasks = helpersFrom(now.context.session.entries.list("numaru:task"));
        const delegate = service<DelegateService>("delegate");
        for (const helper of tasks.values()) if (active(helper)) helper.activity = lastLine(delegate?.status(helper.id)?.text ?? "");
        const processes = [...workers.values()].map((worker): Helper => {
          const model = worker.answered ?? worker.model;
          return {
            id: worker.id,
            name: clean(worker.title),
            state: worker.state,
            startedAt: Date.parse(worker.startedAt ?? worker.createdAt),
            finishedAt: worker.state === "queued" || worker.state === "running" ? undefined : Date.parse(worker.updatedAt),
            activity: worker.activity && clean(worker.activity),
            turns: worker.turns,
            model: model && `${model.provider}/${model.id}`,
          };
        });
        now.helpers = visible([...tasks.values(), ...processes]);
        // The time of a helper at work goes on without any event.
        if (now.helpers.some(active)) {
          now.tick ??= setInterval(() => {
            quietly(() => readHelpers(now));
            draw();
          }, tickMs);
          now.tick.unref();
        } else {
          clearInterval(now.tick);
          now.tick = undefined;
        }
      }
      async function readGit(now: Live, floor = gitFloorMs): Promise<void> {
        if (!now.settings.sections.files || Date.now() - now.gitAt < floor) return;
        now.gitAt = Date.now();
        const root = await now.root;
        const state = root === undefined ? undefined : await readState(root);
        if (!state || now !== live) return;
        now.git = state;
        draw();
      }
      function readMemory(now: Live): void {
        if (!now.settings.sections.memory || Date.now() - now.memoryAt < memoryFloorMs) return;
        now.memoryAt = Date.now();
        now.memory = service<MemoryStateService>("memoryState")?.current();
      }
      function refresh(): void {
        const now = live;
        if (!now) return;
        // Not within the event: the session waits for its handlers.
        setImmediate(() => {
          if (now !== live) return;
          quietly(() => readHelpers(now));
          quietly(() => readMemory(now));
          void readGit(now);
          void now.usage?.poll();
          draw();
        });
      }
      function count(now: Live, { input, output, cacheRead = 0, cacheWrite = 0, cost }: Usage): void {
        const { totals } = now;
        const prompt = input + cacheRead + cacheWrite;
        now.totals = {
          input: totals.input + input,
          output: totals.output + output,
          cost: totals.cost + (cost?.total ?? 0),
          cacheShare: prompt > 0 ? cacheRead / prompt : undefined,
        };
      }

      service<WorkersService>("workers")?.onChange(({ worker }) => {
        workers.set(worker.id, worker);
        const now = live;
        if (!now) return;
        quietly(() => readHelpers(now));
        draw();
      });
      api.on("session_start", (_event, context) => {
        const stored = shared.settings<Settings>("panel");
        if (context.mode !== "tui" || !context.ui.hasUI || !(stored.enabled || api.getFlag(flag) === true)) return;
        const settings = { ...stored, sections: { ...defaults.sections, ...stored.sections } };
        const now: Live = {
          context,
          settings,
          startedAt: Date.now(),
          totals: { input: 0, output: 0, cost: 0 },
          tokens: undefined,
          tools: [],
          helpers: [],
          root: settings.sections.files ? findRoot(context.cwd) : Promise.resolve(undefined),
          git: undefined,
          gitAt: 0,
          memory: undefined,
          memoryAt: 0,
          window: undefined,
          usage: undefined,
          redraw: undefined,
          tick: undefined,
          aside: false,
        };
        const amount = (value: unknown) => (typeof value === "number" ? value : 0);
        // What earlier processes of this session have used.
        for (const { data } of context.session.entries.list("numaru:usage"))
          if (isRecord(data))
            count(now, {
              input: amount(data.input),
              output: amount(data.output),
              cacheRead: amount(data.cacheRead),
              cacheWrite: amount(data.cacheWrite),
              cost: { total: amount(data.cost) },
            });
        live = now;
        if (settings.sections.usage) {
          now.usage = createUsage({
            agentDir: shared.agentDir(),
            path: join(shared.configRoot(), "cache", "side-panel-usage.json"),
            pollMs: settings.usagePollSeconds * 1000,
            onChange: draw,
            ...(fetcher ? { fetcher } : {}),
          });
          now.usage.start();
        }
        quietly(() => render(now));
        refresh();
      });
      api.on("message_end", ({ message }) => {
        if (!live || message.role !== "assistant" || !message.usage) return;
        const { usage } = message;
        const all = usage.totalTokens || usage.input + usage.output + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
        // An answer that was broken off carries no counts.
        if (all === 0) return;
        count(live, usage);
        live.tokens = all;
        refresh();
      });
      api.on("turn_end", refresh);
      api.on("agent_settled", refresh);
      api.on("session_compact", () => {
        if (live) live.tokens = undefined;
        draw();
      });
      api.on("tool_execution_start", ({ toolName, args }) => {
        if (!live) return;
        live.tools = [...live.tools, { name: clean(toolName), detail: detailOf(args) }].slice(-maxTools);
        refresh();
      });
      api.on("tool_execution_end", () => {
        if (live) void readGit(live);
      });
      api.on("input", () => {
        if (live) live.tools = [];
      });
      api.on("session_shutdown", () => {
        const now = live;
        live = undefined;
        workers.clear();
        clearTimeout(now?.redraw);
        clearInterval(now?.tick);
        now?.usage?.stop();
        now?.context.ui.setWidget(widget, undefined);
      });

      const off = ({ ui }: Context) => ui.notify("The panel is off in this session. Start with --side-panel, or set panel.enabled.", "info");
      /** The panel steps aside while something is read. */
      async function open(now: Live, context: Context, title: string, rows: readonly Row[]): Promise<void> {
        now.aside = true;
        context.ui.setWidget(widget, undefined);
        try {
          await show(context, viewer, title, rows);
        } finally {
          now.aside = false;
          draw();
        }
      }
      const wrapped = (lines: readonly string[]): Row[] => lines.flatMap((line) => wrapText(line, textWidth)).map((text) => ({ text }));
      api.registerCommand("side-panel-diff", {
        description: "Show the change of a file that the panel lists.",
        async run(_args, context) {
          const now = live;
          if (!now) return off(context);
          await readGit(now, 0);
          const state = now.git;
          if (!state || state.files.length === 0) return context.ui.notify("Nothing has changed in the working copy.", "info");
          const files = new Map(state.files.map((file) => [fileLabel(file), file]));
          const file = files.get((await context.ui.select("Show the change of", [...files.keys()])) ?? "");
          if (file) await open(now, context, `${clean(file.path)}  (change, read-only)`, await readDiff(state.root, file));
        },
      });
      api.registerCommand("side-panel-show", {
        description: "Show the whole text of what the panel cuts short: the goal, the memory, unchecked claims, or a sub-agent.",
        async run(_args, context) {
          const now = live;
          if (!now) return off(context);
          quietly(() => readHelpers(now));
          const { goal, memory, helpers, unchecked = [] } = facts(now);
          const views = new Map<string, () => string[]>();
          if (goal) views.set("goal", () => [goal.goal.objective, ...(goal.goal.reason ? ["", goal.goal.reason] : [])]);
          if (unchecked.length > 0)
            views.set("claims without a check", () => [
              "Claims of answers in this session that no check of the session supports yet:",
              ...unchecked.flatMap(({ sentence, reason }) => ["", `- ${sentence}`, ...(reason ? [`  (${reason})`] : [])]),
            ]);
          if (memory)
            views.set("memory", () => [
              `memory: ${memory.identity}`,
              `failed reflections in a row: ${memory.streak}`,
              ...(memory.parkedAt ? [`paused since: ${memory.parkedAt}`, `next try: ${memory.nextProbeAt}`] : []),
              `batches that wait for fact extraction: ${memory.factsQueued}`,
              ...(memory.failure ? ["", memory.failure] : []),
            ]);
          for (const helper of helpers)
            views.set(`agent ${helper.name} (${helper.id.slice(0, 8)})`, () => [
              `state: ${helper.state}`,
              `time: ${duration((helper.finishedAt ?? Date.now()) - helper.startedAt)}`,
              ...(helper.model ? [`model: ${helper.model}`] : []),
              ...(helper.turns ? [`turns: ${helper.turns}`] : []),
              `id: ${helper.id}`,
              "",
              workers.get(helper.id)?.text || service<DelegateService>("delegate")?.status(helper.id)?.text || "(it has not said anything yet)",
            ]);
          if (views.size === 0) return context.ui.notify("There is no goal, no memory, no unchecked claim and no sub-agent in this session.", "info");
          const choice = (await context.ui.select("Show", [...views.keys()])) ?? "";
          const view = views.get(choice);
          if (view) await open(now, context, choice, wrapped(view()));
        },
      });
    },
  };
}
export const panel: FeatureModule = createPanel();
