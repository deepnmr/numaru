// Workers: helpers that run as processes of their own and keep a saved session. Unlike a `task` child they can be
// spoken to after they finished, and continued after a restart. Teams and the graph runner are built on them.
import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, rmSync, statSync, fstatSync } from "node:fs";
import { homedir, tmpdir, availableParallelism } from "node:os";
import { join, parse, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { FeatureModule, ModelRef } from "../contract.ts";
import { ensurePrivateDir, isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { heldElsewhere, ownMark } from "../core/process.ts";
import { redactSecrets } from "../core/secrets.ts";
import type { ChainModel, DelegateService, ModelsService, WorkerChange, WorkerRecord, WorkerRequest, WorkersService } from "../services.ts";
import { startWorker, type StartWorker, type WorkerProcess } from "./process.ts";

const retentionMs = 7 * 24 * 60 * 60 * 1000;
const tailBytes = 256 * 1024;
/** Tools that only make sense in the session that leads the work. */
const leadOnly = /^(task|team|thread|goal|ulw|session|workflow|ask$|evidence$|screen|monitor$|bg_|browser$|image_|html_render$|todo$|tool_search$)/;
/** Tools of the engine itself, which every agent that may write keeps. */
const builtIn = new Set(["read", "write", "edit", "bash", "grep", "find", "ls"]);
export const continueNote =
  "The process that carried this session was stopped before your last turn was finished. Check what is already done, then go on from there. Do not repeat work that is complete.";

interface Entry {
  record: WorkerRecord;
  process?: WorkerProcess;
  /** Said as soon as the worker has a slot. */
  waiting: string[];
  /** Models still to try when the first turn cannot be answered. */
  models: ChainModel[];
  /** Providers one model of which has spent a usage limit. */
  limited?: Set<string>;
  /** Its silence was told; a sign of work clears it. */
  quietTold?: boolean;
}
interface Settings {
  perModel: number;
  total: number;
}
export class WorkerError extends Error {}

/** Spent usage limits that the delegate feature keeps for the session, beyond its service interface. */
interface SpentLimits {
  spent(model: ModelRef): string | undefined;
  note(model: ModelRef, scope: "model" | "account", error: string): void;
}
const limitsOf = (delegate: DelegateService | undefined) => (delegate as (DelegateService & Partial<{ limits: SpentLimits }>) | undefined)?.limits;

/** What to change when no model of a chain is connected. */
const advice = (category: string, chain: readonly ModelRef[], known: readonly ModelRef[]) => {
  const missing = [...new Set(chain.map(({ provider }) => provider))].filter((provider) => !known.some((model) => model.provider === provider));
  return `${missing.length > 0 ? `Not connected in this session: ${missing.join(", ")}. ` : ""}Fix: point models.categories.${category} at models this session has (/models lists the chains), sign in to the provider, or run nmr models sync to refresh the list of models.`;
};

/** The last message of a saved session: how it ended decides whether work was cut off. */
export function lastMessage(file: string): Record<string, unknown> | undefined {
  let raw: string;
  try {
    const fd = openSync(file, "r");
    try {
      const { size } = fstatSync(fd);
      for (let length = Math.min(size, tailBytes); ; length = Math.min(size, length * 4)) {
        const buffer = Buffer.alloc(length);
        readSync(fd, buffer, 0, length, size - length);
        raw = buffer.toString("utf8");
        const lines = raw.split("\n");
        // The first piece may be the end of a longer line.
        for (const line of (length < size ? lines.slice(1) : lines).reverse()) {
          try {
            const entry: unknown = JSON.parse(line);
            if (isRecord(entry) && entry.type === "message" && isRecord(entry.message)) return entry.message;
          } catch {
            // A line cut off by a crash.
          }
        }
        if (length >= size) return undefined;
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** Where a worker may run: the same folders the engine refuses for its own children are refused here. */
function checkedFolder(path: string, agentDir: string): string {
  const cwd = realpathSync(path);
  const real = (folder: string) => (existsSync(folder) ? realpathSync(folder) : folder);
  const settings = real(agentDir);
  if (cwd === parse(cwd).root || cwd === real(homedir()) || cwd === real(tmpdir()) || cwd === settings || cwd.startsWith(settings + sep))
    throw new WorkerError(`Work cannot be handed out in ${cwd}. Start nmr in a project folder.`);
  return cwd;
}

/** The starter is replaced only in tests; production always runs separate processes. */
/** A worker that shows no sign of work this long is told to the session that waits for it; it is looked for this often. */
export const silence = { ms: 2 * 60 * 60 * 1000, everyMs: 60_000 };

export function createWorkers(start: StartWorker = startWorker): FeatureModule {
  return {
    name: "workers",
    settings: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          perModel: { type: "integer", minimum: 0, maximum: 1000, description: "Workers (graph nodes and team members) that may be at work on one model at once; 0 sets no limit" },
          total: { type: "integer", minimum: 0, maximum: 1000, description: "Workers at work at once in this session; 0 stands for twice the processor count, at least 8" },
        },
      },
      defaults: { perModel: 5, total: 0 },
    },
    setup(api, shared) {
      const root = () => join(shared.configRoot(), "workers");
      const folder = (id: string) => join(root(), id);
      /** Workers this process has set to work or carries. Others are read from their files each time. */
      const entries = new Map<string, Entry>();
      let lastSession: string | undefined;
      /** A closing session has no context any more, but is still asked about its workers. */
      const here = (): string | undefined => {
        try {
          lastSession = api.context().session.id();
        } catch {
          // The last answer still holds.
        }
        return lastSession;
      };
      const listeners = new Set<(change: WorkerChange) => void>();
      let queue: Entry[] = [];
      const at = () => new Date().toISOString();
      const limits = () => {
        const { perModel, total } = shared.settings<Settings>("workers");
        return { perModel: perModel || Infinity, total: total || Math.max(8, availableParallelism() * 2) };
      };
      const save = ({ record }: Entry) =>
        writePrivateFile(join(folder(record.id), "record.json"), `${JSON.stringify({ ...record, activity: undefined })}\n`);
      const tell = (entry: Entry, kind: WorkerChange["kind"]) => {
        for (const listener of [...listeners])
          try {
            listener({ kind, worker: { ...entry.record } });
          } catch (error) {
            api.emit("workers_listener_failed", { id: entry.record.id, error: String(error) });
          }
      };
      const enter = (entry: Entry, state: WorkerRecord["state"], more: Partial<WorkerRecord> & { failure?: "process_ended" | undefined } = {}) => {
        entries.set(entry.record.id, entry);
        Object.assign(entry.record, { state, updatedAt: at(), holder: process.pid, holderMark: ownMark() }, more);
        save(entry);
        tell(entry, "state");
      };
      const live = (record: WorkerRecord) => record.state === "queued" || record.state === "running";
      const keyOf = (model: ModelRef | undefined) => {
        const used = model ?? api.context().session.model.current();
        return used ? `${used.provider}/${used.id}` : "";
      };
      function stored(id: string): Entry | undefined {
        if (!/^w-[0-9a-f-]{36}$/.test(id)) return undefined;
        const saved = readJsonFile(join(folder(id), "record.json"));
        return isRecord(saved) && saved.id === id ? { record: saved as unknown as WorkerRecord, waiting: [], models: [] } : undefined;
      }
      function find(id: string): Entry | undefined {
        const known = entries.get(id);
        if (known) return known;
        const entry = stored(id);
        return entry && (entry.record.session === undefined || entry.record.session === here()) ? entry : undefined;
      }
      /** Another process has it in hand: what is written here would neither stop nor reach it. */
      const elsewhere = ({ record }: Entry) =>
        !entries.has(record.id) && record.holder !== undefined && heldElsewhere({ pid: record.holder, mark: record.holderMark, writtenAt: Date.parse(record.updatedAt) });
      const hasSession = (entry: Entry): entry is Entry & { record: { sessionFile: string } } =>
        entry.record.sessionFile !== undefined && existsSync(entry.record.sessionFile);

      function pump(): void {
        const { perModel, total } = limits();
        const running = [...entries.values()].filter((entry) => entry.record.state === "running");
        const lanes = new Map<string, number>();
        for (const { record } of running) lanes.set(keyOf(record.model), (lanes.get(keyOf(record.model)) ?? 0) + 1);
        let count = running.length;
        const left: Entry[] = [];
        const ready: Entry[] = [];
        for (const entry of queue) {
          const lane = keyOf(entry.record.model);
          if (count >= total || (lanes.get(lane) ?? 0) >= perModel) {
            left.push(entry);
            continue;
          }
          count++;
          lanes.set(lane, (lanes.get(lane) ?? 0) + 1);
          ready.push(entry);
        }
        queue = left;
        for (const entry of ready) {
          enter(entry, "running", { startedAt: entry.record.startedAt ?? at() });
          // A listener may have stopped it on the way.
          if (entry.record.state === "running") open(entry);
        }
      }
      function open(entry: Entry): void {
        const { record } = entry;
        entries.set(record.id, entry);
        if (!entry.process) {
          const sessionDir = ensurePrivateDir(join(folder(record.id), "session"));
          const instructions = join(folder(record.id), "instructions.md");
          let self: WorkerProcess | undefined = undefined;
          try {
            self = start({
              cwd: record.cwd,
              sessionDir,
              sessionFile: hasSession(entry) ? record.sessionFile : undefined,
              model: record.model,
              tools: record.tools,
              instructions: existsSync(instructions) ? instructions : undefined,
              env: record.env,
              async dialog({ method, title, message, options }) {
                const { ui } = api.context();
                if (!ui.hasUI) return undefined;
                tellLead(`Worker ${record.title} (${record.id}) waits for an answer on the screen: ${title.slice(0, 200)}. It goes on when the person has answered.`);
                const label = `${record.title.slice(0, 60)}: ${title}`;
                if (method === "confirm") return ui.confirm(label, message);
                return method === "select" ? ui.select(label, options) : ui.input(label);
              },
              on(event) {
                // Events of a process that was replaced or closed say nothing about the worker.
                if (entry.process !== self && self !== undefined) return;
                receive(entry, event);
              },
            });
          } catch (error) {
            finish(entry, "failed", { error: error instanceof Error ? error.message : String(error) });
            return;
          }
          entry.process = self;
        }
        for (const message of entry.waiting.splice(0)) entry.process.say(message);
      }
      const receive: (entry: Entry, event: Parameters<Parameters<StartWorker>[0]["on"]>[0]) => void = (entry, event) => {
        const { record } = entry;
        switch (event.kind) {
          case "opened":
            record.sessionFile = event.sessionFile ?? record.sessionFile;
            record.sessionId = event.sessionId ?? record.sessionId;
            save(entry);
            tell(entry, "activity");
            break;
          case "started":
            // A team member starts a turn by itself when a message reaches it.
            if (record.state !== "running") enter(entry, "running", { epoch: record.epoch + 1, error: undefined, startedAt: record.startedAt ?? at() });
            break;
          case "activity":
            record.lastActivityAt = at();
            entry.quietTold = false;
            if (event.tool) {
              record.toolCalls++;
              record.activity = event.tool;
            } else {
              record.turns++;
              if (event.line) record.activity = redactSecrets(event.line).text.slice(0, 200);
            }
            tell(entry, "activity");
            break;
          case "settled": {
            if (record.state !== "running") break;
            const first = record.epoch === 1 && event.text === "" && record.toolCalls === 0;
            const { error } = event;
            const { model } = record;
            const models = first && shared.hasService("models") ? shared.service<ModelsService>("models") : undefined;
            const blocked = error !== undefined && models?.blockReason(error, true) !== undefined;
            const limit = blocked && model ? models?.limitScope(error, model) : undefined;
            // An unclear limit gets one more model of its provider; when that one is spent too, so is the account.
            const spent = limit === "unclear" && model !== undefined && entry.limited?.has(model.provider);
            if (limit && model && error) limitsOf(shared.hasService("delegate") ? shared.service<DelegateService>("delegate") : undefined)?.note(model, spent || limit === "account" ? "account" : "model", error);
            if (limit && model) (entry.limited ??= new Set()).add(model.provider);
            if (blocked && model && (spent || models?.signedOut(error, model))) entry.models = entry.models.filter(({ provider }) => provider !== model.provider);
            if (blocked) entry.models = entry.models.filter((next) => limitsOf(shared.hasService("delegate") ? shared.service<DelegateService>("delegate") : undefined)?.spent(next) === undefined);
            if (blocked && entry.models.length > 0) {
              // Nothing was done yet: the next model starts over with the same request.
              entry.process?.close();
              delete entry.process;
              rmSync(join(folder(record.id), "session"), { recursive: true, force: true });
              const next = entry.models.shift();
              // A model of the list without a level of its own thinks as hard as the one before.
              const level = next?.level ?? record.model?.level;
              Object.assign(record, { model: next && level ? { ...next, level } : next, sessionFile: undefined, sessionId: undefined });
              entry.waiting = [record.prompt];
              open(entry);
              break;
            }
            finish(entry, event.error === undefined ? "completed" : "failed", {
              text: event.text || (event.error === undefined ? "" : record.text),
              error: event.error === undefined ? undefined : redactSecrets(event.error).text.slice(0, 1024),
              answered: event.model ?? record.answered,
            });
            break;
          }
          case "ended":
            delete entry.process;
            if (live(record)) finish(entry, "failed", { error: redactSecrets(event.reason).text.slice(0, 1024), failure: "process_ended" });
            break;
        }
      };
      /** `failure` tells that the process died under the work, which a graph may start again. */
      function finish(entry: Entry, state: "completed" | "failed" | "cancelled", more: Partial<WorkerRecord> & { failure?: "process_ended" | undefined }): void {
        queue = queue.filter((item) => item !== entry);
        entry.waiting = [];
        if (state === "cancelled" || !entry.record.stays) close(entry);
        enter(entry, state, { activity: undefined, failure: undefined, ...more });
        pump();
      }
      function close(entry: Entry): void {
        const { process } = entry;
        delete entry.process;
        process?.close();
      }
      /** Puts a worker in line with something to say. */
      function line(entry: Entry, message: string, epoch: number): void {
        entry.waiting.push(message);
        enter(entry, "queued", { epoch, error: undefined });
        if (!queue.includes(entry)) queue.push(entry);
        pump();
      }

      const service: WorkersService = {
        start(request: WorkerRequest) {
          const delegate = shared.hasService("delegate") ? shared.service<DelegateService>("delegate") : undefined;
          const agent = delegate?.agent(request.agent ?? "worker");
          if (!agent && (request.agent !== undefined || delegate))
            throw new WorkerError(`Unknown agent: ${request.agent ?? "worker"}. Known agents: ${(delegate?.agentNames() ?? []).join(", ") || "none"}.`);
          const { session } = api.context();
          const category = request.category ?? agent?.category ?? "default";
          const models = shared.hasService("models") ? shared.service<ModelsService>("models") : undefined;
          const known = session.model.list();
          const same = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.id === b.id;
          const kept = request.model && models?.excluded(request.model);
          if (request.model && kept) throw new WorkerError(`models.exclude (${kept}) keeps ${request.model.provider}/${request.model.id} out. Give the node another model, or leave model out.`);
          const wanted: ChainModel[] = request.model ? [request.model] : (models?.chain(category) ?? []);
          const connected = wanted.filter((model) => known.some((item) => same(item, model)));
          if (wanted.length > 0 && connected.length === 0)
            throw new WorkerError(
              `No model for ${request.model ? "this node" : `category "${category}"`} is connected: ${wanted.map((model) => `${model.provider}/${model.id}`).join(", ")}. ${request.model ? "Give the node a model this session has, or leave model out." : advice(category, wanted, known)}`,
            );
          const limits = limitsOf(delegate);
          const usable = connected.filter((model) => limits?.spent(model) === undefined);
          if (connected.length > 0 && usable.length === 0)
            throw new WorkerError(
              `Every model for ${request.model ? "this node" : `category "${category}"`} has spent its usage limit:\n${connected.map((model) => `${model.provider}/${model.id}: ${limits?.spent(model)}`).join("\n")}\nWait until then, or point models.categories.${category} at models of another provider.`,
            );
          // Never more than this session may use, and nothing that belongs to the lead.
          const active = session.activeTools();
          const looking = active.includes("read") ? ["grep", "find", "ls"] : [];
          // A team member keeps the tools of its agent, as a reader always does; a graph node may use what the session has.
          const member = request.owner.startsWith("team:");
          const tools = (
            agent?.readOnly
              ? [...active, ...looking].filter((name) => agent.tools.includes(name))
              : agent && member
                ? active.filter((name) => builtIn.has(name) || agent.tools.includes(name))
                : active
          ).filter((name) => !leadOnly.test(name));
          const id = `w-${randomUUID()}`;
          const record: WorkerRecord = {
            id,
            owner: request.owner,
            session: here(),
            holder: process.pid,
            holderMark: ownMark(),
            title: request.title,
            state: "queued",
            text: "",
            error: undefined,
            prompt: request.prompt,
            cwd: checkedFolder(request.cwd ?? session.cwd(), shared.agentDir()),
            agent: agent?.name,
            category,
            model: usable[0] ?? session.model.current(),
            answered: undefined,
            tools: [...new Set([...tools, ...(request.tools ?? [])])],
            env: request.env ?? {},
            stays: request.stays === true,
            epoch: 1,
            turns: 0,
            toolCalls: 0,
            createdAt: at(),
            updatedAt: at(),
          };
          const instructions = [
            agent?.instructions,
            shared.settings<{ categoryInstructions?: Record<string, string> }>("delegate").categoryInstructions?.[category],
          ].filter(Boolean);
          if (instructions.length > 0) writePrivateFile(join(folder(id), "instructions.md"), `${instructions.join("\n\n")}\n`);
          const entry: Entry = { record, waiting: [request.prompt], models: usable.slice(1) };
          entries.set(id, entry);
          save(entry);
          queue.push(entry);
          // The caller first learns the id, then what becomes of it.
          queueMicrotask(pump);
          return { ...record };
        },
        get: (id) => {
          const entry = find(id);
          return entry && { ...entry.record };
        },
        claim(id) {
          const entry = entries.get(id) ?? stored(id);
          if (!entry || entry.record.session === here()) return;
          entry.record.session = here();
          save(entry);
        },
        send(id, text) {
          const entry = find(id);
          if (!entry) throw new WorkerError(`Unknown worker: ${id}.`);
          const { record } = entry;
          if (record.state === "queued") {
            if (!queue.includes(entry)) throw new WorkerError(`Worker ${id} is carried by no process of this session.`);
            entry.waiting.push(text);
            return "queued";
          }
          if (record.state === "running") {
            if (!entry.process) throw new WorkerError(`Worker ${id} is carried by no process of this session.`);
            entry.process.say(text);
            return "steer";
          }
          if (record.state === "cancelled") throw new WorkerError(`Worker ${id} was cancelled and cannot be continued.`);
          if (!entry.process && !hasSession(entry)) throw new WorkerError(`Worker ${id} left no saved session to continue.`);
          line(entry, text, record.epoch + 1);
          return "revive";
        },
        cancel(id, reason) {
          const entry = find(id);
          if (!entry || !live(entry.record) || elsewhere(entry)) return false;
          finish(entry, "cancelled", { error: reason });
          return true;
        },
        release(id) {
          const entry = find(id);
          if (!entry || elsewhere(entry)) return;
          if (live(entry.record)) finish(entry, "cancelled", { error: "Released." });
          else close(entry);
        },
        resume(id) {
          const entry = find(id);
          if (!entry || !live(entry.record)) return "ended";
          if (entry.process || queue.includes(entry)) return "running";
          if (!hasSession(entry)) return "never_started";
          const last = lastMessage(entry.record.sessionFile);
          if (last?.role === "assistant" && (last.stopReason === "stop" || last.stopReason === "length")) {
            // The turn was finished; only the news of it was lost.
            const text = Array.isArray(last.content)
              ? last.content.map((part: unknown) => (isRecord(part) && part.type === "text" ? String(part.text) : "")).join("")
              : "";
            finish(entry, "completed", { text });
            return "ended";
          }
          line(entry, continueNote, entry.record.epoch + 1);
          return "running";
        },
        reopen(id) {
          const entry = find(id);
          if (!entry) return false;
          if (!entry.process && hasSession(entry)) open(entry);
          return entry.process !== undefined;
        },
        suspend(owner) {
          for (const entry of entries.values()) {
            if (!entry.record.owner.startsWith(owner)) continue;
            queue = queue.filter((item) => item !== entry);
            const carried = entry.process !== undefined || live(entry.record);
            close(entry);
            if (carried) {
              // The record keeps its state: that is how a later session sees what was cut off.
              Object.assign(entry.record, { holder: undefined, holderMark: undefined });
              save(entry);
            }
            entries.delete(entry.record.id);
          }
        },
        onChange(listener) {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
      };
      shared.provide("workers", service);

      /** News for the session that waits for its workers: it is woken by it. */
      const tellLead = (text: string) => {
        try {
          api.context().session.sendMessage({ type: "worker-notice", text, display: false }, { triggerTurn: true, deliverAs: "steer" });
        } catch {
          // A closing session has nobody left to tell.
        }
      };
      let watch: ReturnType<typeof setInterval> | undefined;
      const listen = () => {
        const now = Date.now();
        for (const entry of entries.values()) {
          const { record } = entry;
          const since = Math.max(Date.parse(record.lastActivityAt ?? record.updatedAt), Date.parse(record.updatedAt));
          if (record.state !== "running" || !entry.process || entry.quietTold || now - since < silence.ms) continue;
          entry.quietTold = true;
          tellLead(
            `Worker ${record.title} (${record.id}) has shown no sign of work for ${Math.round((now - since) / 60_000)} minutes. Look at it with task_output; send it a message, or cancel it with task_cancel if it is stuck.`,
          );
        }
      };
      api.on("session_start", () => {
        clearInterval(watch);
        watch = setInterval(listen, silence.everyMs);
        watch.unref();
        setTimeout(() => {
          if (!existsSync(root())) return;
          for (const name of readdirSync(root()))
            try {
              const file = join(root(), name, "record.json");
              if (!entries.has(name) && /^w-/.test(name) && Date.now() - statSync(file).mtimeMs > retentionMs) rmSync(join(root(), name), { recursive: true, force: true });
            } catch {
              // Being created or removed by another process.
            }
        }, 0).unref();
      });
      api.on("session_shutdown", () => {
        clearInterval(watch);
        service.suspend("");
      });
    },
  };
}

export const workers: FeatureModule = createWorkers();
