// Kibitzer: one resident, read-only advisor per session. It follows the session as short masked events, is asked only
// when a stored note it has not judged yet comes into play, and can do one thing: pass such a note on.
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { FeatureModule, ModelRef, Session } from "../contract.ts";
import { kibitzerRole } from "../core/launch.ts";
import { ensurePrivateDir, isRecord, writePrivateFile } from "../core/private-files.ts";
import { holdsSecret, maskAssignments, maskEnvironment, maskShortKeys, redactSecrets } from "../core/secrets.ts";
import type { GuardService, KibitzerStateService, MemoryService, ModelsService } from "../services.ts";
import { searchPolicy } from "../guard/search-rules.ts";
import { clip, createEvents } from "./events.ts";
import { excerpt, excerptWords, planQueries, rank, type Note } from "../core/rank.ts";
import { startResident, type Resident, type StartResident, type ToolAnswer } from "./resident.ts";
import { caps, defaults, effective, schema, type Settings } from "./settings.ts";
import { acquireSlot } from "./slots.ts";
import { envelope, hintProblem, instructions, recollection, type Nudge } from "./text.ts";
import { fileTools } from "./worker.ts";
import { readFile, searchFiles, type Access } from "./workspace.ts";

const entryType = "kibitzer";
const quietMs = 90_000;
const longestMs = 300_000;
const cooldownMs = 600_000;
const cooldownWakes = 2;
const candidates = 5;
const recentPrompts = 6;
const recentTools = 8;
const traceDays = 7;

/** Listings such as `ls` or `find` show names, never what a file holds, so they do not count. */
const readingTools: ReadonlySet<string> = new Set(["read", "grep", "bash", "powershell"]);

const words = (value: unknown, found: string[] = []): string[] => {
  if (typeof value === "string") found.push(value);
  else if (Array.isArray(value)) for (const item of value) words(item, found);
  else if (isRecord(value)) for (const item of Object.values(value)) words(item, found);
  return found;
};
const resultText = (result: unknown): string =>
  isRecord(result) && Array.isArray(result.content)
    ? result.content
        .map((part: unknown) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
        .join("\n")
    : "";
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The starter is replaced only in tests; production always runs the separate read-only process. */
export function createKibitzer(start: StartResident = startResident, now: () => number = Date.now): FeatureModule {
  return {
    name: "kibitzer",
    settings: { schema, defaults: { ...defaults } },
    setup(api, shared) {
      if (process.env[kibitzerRole]) return;
      const settings = () => effective(shared.settings<Settings>("kibitzer"), api.context().session.cwd());
      const guard = () => (shared.hasService("guard") ? shared.service<GuardService>("guard") : undefined);
      const mask = (text: string) => maskShortKeys(maskAssignments(maskEnvironment(guard()?.redact(text).text ?? redactSecrets(text).text)));
      const secret = (text: string) => guard()?.holdsSecret(text) ?? holdsSecret(text);
      const memory = () => (shared.hasService("memory") ? shared.service<MemoryService>("memory") : undefined);
      /** Sign-ins, conversations and memories are no project files, wherever the session works. */
      const access = (): Access => ({
        policy: searchPolicy(join(shared.agentDir(), "engine.json")),
        closed: [shared.agentDir(), ...["memory", "workers", "kibitzer"].map((name) => join(shared.configRoot(), name))],
        transcripts: [api.context().session.file()].flatMap((file) => (file ? [dirname(file)] : [])),
      });
      /** The resident may open files only while the session itself has a tool that shows what is in them. */
      const files = () => api.context().session.activeTools().some((name) => readingTools.has(name));
      const folder = () => join(shared.configRoot(), "kibitzer");
      const log = createEvents(() => ({ ...caps, ...settings().eventCaps }), mask);
      const stopped = new AbortController();

      // What the agent has been told, and what still waits to be told. Kept in the session, so a resume knows it.
      const surfaced = new Set<string>();
      let pending: Nudge[] = [];
      // What the current resident has been shown (note name -> wake), and what it may name in a nudge.
      const offered = new Map<string, number>();
      const known = new Set<string>();
      const waiting = new Map<string, Note>();
      const tools = new Set<string>();
      let resident: Resident | undefined;
      let handover: { rejected: string[]; delivered: string[] } | undefined;
      let turn: { accepted: Nudge[]; calls: number; stop: string | undefined; startedAt: number; arm(): void } | undefined;
      let busy = false;
      let running = false;
      let seenMessages = 0;
      let task = "";
      let carried = "";
      let wakes = 0;
      let failures = 0;
      /** Models the engine did not open when a resident asked for them, and the one the resident runs. */
      const refused = new Set<string>();
      let used: ModelRef | undefined;
      const keyOf = (model: ModelRef | undefined) => (model ? `${model.provider}/${model.id}` : "");
      let last: { at: string; failed: boolean } | undefined;
      let retryAt = 0;
      let told = false;
      let toldSession = false;
      let spoke: number[] = [];
      const prompts: string[] = [];
      const toolTexts: string[] = [];

      const save = (session: Session, added: readonly string[] = []) =>
        session.entries.append(entryType, { surfaced: added, pending });
      const deliver = (session: Session) => {
        if (pending.length === 0) return;
        const nudges = pending;
        pending = [];
        session.sendMessage({ type: entryType, text: recollection(nudges), display: true }, { deliverAs: "steer" });
        save(session);
      };

      shared.provide<KibitzerStateService>("kibitzerState", {
        current: () => ({ wakes, lastWakeAt: last?.at, lastFailed: last?.failed ?? false, surfaced: surfaced.size, waiting: pending.length }),
      });

      function notes(): Note[] {
        const service = memory();
        if (!service) return [];
        if (service.documents) return service.documents();
        return service.list().flatMap((note) => {
          const body = service.read(note.name)?.body;
          return body === undefined ? [] : [{ name: note.name, description: note.description, body }];
        });
      }

      async function answer(tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
        const current = turn;
        if (!current || stopped.signal.aborted) return { text: "This turn is over.", failed: true };
        if (tool === "nudge") return nudge(current, String(args.name), String(args.hint));
        if (fileTools.has(tool) && !files()) return { text: "This session has no access to files.", failed: true };
        const { toolBudget, queryExpansion } = settings();
        if (++current.calls > toolBudget) {
          current.stop ??= "budget";
          resident?.abort();
          return { text: "No tool calls are left in this turn.", failed: true };
        }
        const session = api.context().session;
        if (tool === "read")
          return {
            text: mask(
              readFile(
                session.cwd(),
                access(),
                String(args.path),
                typeof args.offset === "number" ? args.offset : undefined,
                typeof args.limit === "number" ? args.limit : undefined,
              ),
            ),
          };
        if (tool === "project_search")
          return {
            text: mask(
              await searchFiles(session.cwd(), access(), String(args.pattern), typeof args.path === "string" ? args.path : ".", args.ignoreCase === true),
            ),
          };
        if (tool === "session_entries") {
          const since = Math.max(0, Number(args.since) || 0);
          const page = session.messages().slice(since, since + 30);
          return {
            text:
              page.map((message, i) => `${since + i + 1} ${message.role}: ${clip(mask(message.text), 600)}`).join("\n") ||
              "Nothing after that position.",
          };
        }
        if (tool === "memory" && args.op === "search" && typeof args.query === "string") {
          const strings = (value: unknown) => list(value).filter((word) => typeof word === "string");
          const added = queryExpansion
            ? {
                synonyms: strings(args.synonyms),
                keywords: strings(args.keywords),
                related: strings(args.related),
                ...(typeof args.noteLine === "string" ? { noteLine: args.noteLine } : {}),
              }
            : undefined;
          const found = rank(notes(), [args.query], 8, added);
          for (const note of found) known.add(note.name);
          return { text: found.map((note) => `${note.name} - ${note.description}`).join("\n") || "No note found." };
        }
        if (tool === "memory" && args.op === "read" && typeof args.name === "string") {
          const note = memory()?.read(args.name);
          return note ? { text: clip(`${note.note.description}\n\n${note.body}`, 6000) } : { text: "No such note.", failed: true };
        }
        return { text: "Unknown request.", failed: true };
      }

      function nudge(current: NonNullable<typeof turn>, name: string, hint: string): ToolAnswer {
        const problem = !known.has(name)
          ? "This note was not offered to you."
          : surfaced.has(name) || current.accepted.some((item) => item.name === name)
            ? "This note was already passed on."
            : current.accepted.length >= settings().maxItems
              ? "No more notes can be passed on in this turn."
              : hintProblem(hint, secret);
        if (problem) return { text: problem, failed: true };
        current.accepted.push({ name, hint: hint.trim() });
        return { text: "Passed on." };
      }

      function models(): ModelRef[] | undefined {
        const { category } = settings();
        const session = api.context().session;
        const chain = shared.hasService("models") ? shared.service<ModelsService>("models").chain(category) : [];
        if (chain.length === 0) {
          // Nothing is configured: stay with the model that already sees this conversation.
          const model = session.model.current();
          if (model && !shared.hasService("models")) return [model];
          const pattern = model && shared.service<ModelsService>("models").excluded(model);
          if (model && pattern) {
            if (!told) {
              told = true;
              api
                .context()
                .ui.notify(
                  `Kibitzer is waiting: no model of category "${category}" is configured, and models.exclude keeps the model of this session (${model.provider}/${model.id}) out by "${pattern}". Set models.categories.${category}.`,
                  "warning",
                );
            }
            return undefined;
          }
          if (model && !toldSession) {
            toldSession = true;
            api
              .context()
              .ui.notify(
                `Kibitzer: no model of category "${category}" is configured, so the model of this session (${model.provider}/${model.id}) also judges stored notes, which adds requests to it. For a cheaper one set models.categories.${category}; to stop it set kibitzer.enabled to false.`,
                "info",
              );
          }
          return model ? [model] : undefined;
        }
        const available = session.model.list();
        const usable = chain.filter((model) =>
          available.some((item) => item.provider === model.provider && item.id === model.id),
        );
        if (usable.length > 0) return usable;
        if (!told) {
          told = true;
          api
            .context()
            .ui.notify(
              `Kibitzer is waiting: no model of category "${category}" is connected (${[...new Set(chain.map((model) => model.provider))].join(", ")}). Use /login, or change models.categories.`,
              "warning",
            );
        }
        return undefined;
      }

      function show(first: boolean, events: string, batch: readonly Note[]): string {
        const { maxItems, toolBudget, queryExpansion } = settings();
        for (const note of batch) {
          offered.set(note.name, wakes);
          known.add(note.name);
        }
        return envelope({
          first,
          events,
          notes: batch,
          maxItems,
          toolBudget,
          related: queryExpansion,
          task,
          handover: first ? handover : undefined,
        });
      }

      function trace(record: Record<string, unknown>) {
        const session = api.context().session.id()?.replace(/[^A-Za-z0-9_-]/g, "_");
        if (!session) return;
        const dir = ensurePrivateDir(join(folder(), "sessions"));
        const path = join(dir, `${session}.jsonl`);
        if (!existsSync(path))
          for (const name of readdirSync(dir))
            if (now() - statSync(join(dir, name)).mtimeMs > traceDays * 86_400_000) rmSync(join(dir, name), { force: true });
        const before = existsSync(path) ? readFileSync(path, "utf8").split("\n").slice(-500).join("\n") : "";
        writePrivateFile(path, `${before}${JSON.stringify({ time: new Date(now()).toISOString(), ...record })}\n`);
      }

      function dismiss() {
        resident?.close();
        resident = undefined;
      }

      async function wake(): Promise<void> {
        if (busy || stopped.signal.aborted || now() < retryAt) return;
        spoke = spoke.filter((time) => now() - time < cooldownMs);
        if (spoke.length >= cooldownWakes) return;
        busy = true;
        let release: (() => void) | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const chain = models();
          if (!chain) return;
          release = await acquireSlot(join(folder(), "slots"), settings().maxConcurrentWakes, stopped.signal);
          if (!release || stopped.signal.aborted) return;
          const batch = [...waiting.values()].filter((note) => !surfaced.has(note.name));
          waiting.clear();
          if (batch.length === 0) return;
          const session = api.context().session;
          const events = [carried, log.take()].filter(Boolean).join("\n");
          carried = "";
          wakes++;
          const first = resident === undefined;
          const left = chain.filter((model) => !refused.has(keyOf(model)));
          const ladder = left.length > 0 ? left : chain;
          let model = resident ? used : ladder[failures % ladder.length];
          const open = (chosen: ModelRef | undefined) => {
            const allowed = files();
            return start({ cwd: session.cwd(), model: chosen, instructions: instructions(allowed), files: allowed, answer });
          };
          resident ??= open(model);
          let active = resident;
          const current = {
            accepted: [] as Nudge[],
            calls: 0,
            stop: undefined as string | undefined,
            startedAt: now(),
            // Quiet time starts again with every message, but one wake never lasts longer than five minutes.
            arm() {
              clearTimeout(timer);
              const left = Math.min(quietMs, current.startedAt + longestMs - now());
              timer = setTimeout(() => {
                current.stop ??= "deadline";
                active.abort();
                timer = setTimeout(dismiss, 5000);
                timer.unref();
              }, Math.max(0, left));
              timer.unref();
            },
          };
          turn = current;
          current.arm();
          const message = show(first, events, batch);
          let result = await active.turn(message);
          // The same wake goes on with the next candidate. One the engine would not open stays out for the session,
          // unless all were refused: then the whole chain is tried again, so the failure is told and not hidden.
          const tried = new Set([keyOf(model)]);
          while (result.unavailable && !stopped.signal.aborted) {
            refused.add(keyOf(model));
            const candidate = ladder.find((item) => !tried.has(keyOf(item)));
            if (!candidate) break;
            tried.add(keyOf(candidate));
            dismiss();
            model = candidate;
            resident = active = open(model);
            result = await active.turn(message);
          }
          if (!result.unavailable) used = model;
          clearTimeout(timer);
          turn = undefined;
          if (stopped.signal.aborted) return;
          const failed = result.error !== undefined && current.stop === undefined;
          if (failed) {
            // The next resident gets the same events and notes, after a pause that doubles up to five minutes.
            dismiss();
            carried = events;
            for (const note of batch) {
              offered.delete(note.name);
              waiting.set(note.name, note);
            }
            retryAt = now() + Math.min(300_000, 1000 * 2 ** failures) * (0.5 + Math.random() / 2);
            if (++failures === 3)
              api
                .context()
                .ui.notify(`Kibitzer failed three times in a row and will keep trying: ${clip(mask(result.error!), 300)}`, "warning");
          } else {
            failures = 0;
            handover = undefined;
          }
          if (current.accepted.length > 0) {
            for (const { name } of current.accepted) surfaced.add(name);
            pending.push(...current.accepted);
            spoke.push(now());
            save(session, current.accepted.map((item) => item.name));
            // Only while a tool runs: later, a message would start one more answer.
            if (running && tools.size > 0) deliver(session);
          }
          if (!failed && result.tokens >= settings().sidecarMaxTokens * 0.6) {
            dismiss();
            const rejected = [...offered].filter(([name, at]) => !surfaced.has(name) && wakes - at + 1 >= 3).map(([name]) => name);
            handover = { rejected, delivered: [...surfaced] };
            for (const name of offered.keys()) if (!rejected.includes(name)) offered.delete(name);
            known.clear();
          }
          last = { at: new Date(now()).toISOString(), failed };
          trace({
            wake: wakes,
            outcome: failed ? "failed" : (current.stop ?? "done"),
            model: model ? `${model.provider}/${model.id}` : undefined,
            offered: batch.map((note) => note.name),
            nudged: current.accepted.map((item) => item.name),
            calls: current.calls,
            tokens: result.tokens,
            ms: now() - current.startedAt,
          });
        } finally {
          clearTimeout(timer);
          turn = undefined;
          busy = false;
          release?.();
        }
      }

      /** Looks for notes the text brings into play. Nothing new means no model call; the events simply wait. */
      function consider() {
        const queries = planQueries(prompts, toolTexts);
        const words = excerptWords(queries);
        for (const note of rank(notes(), queries, candidates))
          if (!offered.has(note.name) && !surfaced.has(note.name)) {
            // The judge sees the passage that matched; it reads the whole note with its memory tool.
            const part = excerpt(note.body, ...words);
            waiting.set(note.name, { ...note, body: part.length < note.body.replace(/\s+/g, " ").trim().length ? `${part}…` : part });
          }
        if (waiting.size === 0) return;
        if (turn && resident && turn.stop === undefined) {
          const batch = [...waiting.values()];
          waiting.clear();
          turn.arm();
          resident.steer(show(false, log.take(), batch));
          return;
        }
        // Advice only: whatever goes wrong here must not reach the session.
        void wake().catch(() => {
          retryAt = now() + 60_000;
        });
      }

      function follow(session: Session): number {
        const messages = session.messages();
        const latest = messages.slice(seenMessages).findLast((message) => message.role === "assistant" && message.text.trim());
        if (latest) log.add("assistant", messages.length, latest.text);
        seenMessages = messages.length;
        return messages.length;
      }
      const quietly = (run: () => void) => {
        try {
          if (settings().enabled && !stopped.signal.aborted) run();
        } catch {
          // Advice only: a broken note or a full disk must not disturb the session.
        }
      };

      api.on("session_start", (_event, { session }) =>
        quietly(() => {
          for (const { data } of session.entries.list(entryType)) {
            if (!isRecord(data)) continue;
            for (const name of list(data.surfaced)) surfaced.add(String(name));
            pending = list(data.pending).filter(
              (item): item is Nudge => isRecord(item) && typeof item.name === "string" && typeof item.hint === "string",
            );
          }
          seenMessages = session.messages().length;
        }),
      );
      api.on("before_agent_start", (event, { session }) =>
        quietly(() => {
          running = true;
          tools.clear();
          deliver(session);
          if (!event.prompt?.trim()) return;
          task ||= clip(mask(event.prompt).replace(/\s+/g, " ").trim(), 200);
          log.add("prompt", follow(session), event.prompt);
          prompts.unshift(event.prompt.slice(0, 8000));
          prompts.splice(recentPrompts);
          consider();
        }),
      );
      // These two events come from the session's own calls only, never from those of its sub-agents.
      api.on("tool_execution_start", (event, { session }) =>
        quietly(() => {
          tools.add(event.toolCallId);
          toolTexts.unshift(...words(event.args).map((text) => text.slice(0, 2000)));
          toolTexts.splice(recentTools);
          log.add("tool_call", follow(session), JSON.stringify(event.args ?? {}), event.toolName);
          consider();
        }),
      );
      api.on("tool_execution_end", (event, { session }) =>
        quietly(() => {
          log.add("tool_result", follow(session), resultText(event.result), event.toolName, event.isError);
          if (running && tools.has(event.toolCallId)) deliver(session);
          tools.delete(event.toolCallId);
        }),
      );
      api.on("turn_end", () => tools.clear());
      api.on("agent_settled", () => {
        running = false;
        tools.clear();
      });
      api.on("session_compact", (_event, { session }) =>
        quietly(() => {
          if (pending.length === 0) return;
          pending = [];
          save(session);
        }),
      );
      api.on("session_shutdown", () => {
        stopped.abort();
        dismiss();
      });
    },
  };
}

export const kibitzer = createKibitzer();
