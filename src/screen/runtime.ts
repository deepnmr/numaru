import { setTimeout as delay } from "node:timers/promises";
import type { Shared, ToolContext, ToolResult } from "../contract.ts";
import { textResult } from "../contract.ts";
import type { GuardService } from "../services.ts";
import { open, type ScreenBackend } from "./backend.ts";
import { audit } from "./audit.ts";
import { Captures, Frames } from "./captures.ts";
import {
  Permissions,
  promptField,
  answer,
  blocked,
  checkTarget,
  classify,
  demand,
} from "./policy.ts";
import { parse, mutations } from "./schema.ts";
import { diff, look, matching } from "./reading.ts";
import type {
  Op,
  Input,
  Output,
  Item,
  Point,
  Intent,
  Permit,
  Target,
  StopReason,
  NodeInfo,
} from "./wire.ts";
const stillDown =
  "Screen control could not confirm that it let go of all keys and buttons. Check your keys and buttons, then use /screen-resume.";
const notReturned =
  "Screen control could not put back what was in front of you. Check which app and window are in front.";
const mayHaveArrived =
  " Part of the input may already have been delivered. Read the window again before you decide what is left to do.";
let occupied = false;
let uncertain = false;
function containsSecret(value: unknown, guard: GuardService): boolean {
  if (typeof value === "string") return guard.holdsSecret(value);
  if (value && typeof value === "object")
    return Object.values(value).some((v: unknown) => containsSecret(v, guard));
  return false;
}
function parametersForApproval(params: Record<string, unknown>) {
  return Object.entries(params)
    .map(
      ([key, value]) => key + ": " + promptField(JSON.stringify(value), 4096),
    )
    .join("\n");
}
export class Runtime {
  private backend?: ScreenBackend | undefined;
  private shared: Shared;
  private factory: typeof open;
  private controller = new AbortController();
  private permissions: Permissions;
  private captures: Captures;
  private frames = new Frames();
  private generations = new Map<
    string,
    {
      gen: string;
      refs: Set<string>;
      app: string;
      nodes: Map<string, NodeInfo>;
      focused?: string | undefined;
    }
  >();
  // Windows whose last input had an effect nobody saw; no input goes there until the window is read again.
  private latched = new Set<string>();
  /** What the helper said it can do beyond the first protocol. */
  private features = new Set<string>();
  /** The last readings of each window, for a later `since`. */
  private readings = new Map<string, Map<string, NodeInfo[]>>();
  private idle: NodeJS.Timeout | undefined;
  private busy = false;
  private closing: Promise<void> | undefined;
  /** What the user was already told is left on the desktop. */
  private told = new Set<string>();
  /** The model gets the error as well, but only the user can look at the desktop and put it right. */
  private tell(c: ToolContext, message: string) {
    if (this.told.has(message)) return;
    this.told.add(message);
    c.ui.notify(message, "error");
  }
  acknowledgeRelease() {
    if (this.poisoned) uncertain = false;
  }
  private poisoned = false;
  private stopping?: Promise<boolean>;
  private now: () => number;
  private sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  constructor(
    shared: Shared,
    factory = open,
    now = () => performance.now(),
    sleep = (ms: number, signal: AbortSignal) =>
      delay(ms, undefined, { signal }),
    permissions = new Permissions(shared.configRoot()),
  ) {
    this.shared = shared;
    this.factory = factory;
    this.now = now;
    this.sleep = sleep;
    this.permissions = permissions;
    this.captures = new Captures(shared.configRoot());
  }
  get stopped() {
    return this.controller.signal.aborted;
  }
  private forget() {
    clearTimeout(this.idle);
    this.generations.clear();
    this.readings.clear();
    this.frames.clear();
  }
  stop(reason: StopReason) {
    this.controller.abort();
    this.forget();
    return (this.stopping ??= (async () => {
      if (this.closing) await this.closing.catch(() => {});
      if (!this.backend) return !this.poisoned;
      try {
        const r = await this.backend.stop(reason);
        return (
          !this.poisoned &&
          r.stopped &&
          r.released &&
          !r.remainingKeys &&
          !r.remainingButtons
        );
      } catch {
        return false;
      }
    })());
  }
  async dispose() {
    const stopping = this.stop("close");
    try {
      // Revoke shared files before shutdown can be interrupted waiting for the helper.
      this.captures.close();
    } finally {
      await stopping;
    }
  }
  private async close() {
    this.forget();
    const b = this.backend;
    if (!b) return;
    try {
      this.closing = b.close();
      await this.closing;
    } catch {
      this.poisoned = true;
      this.controller.abort();
      throw Error("ReleaseUnknown");
    } finally {
      this.backend = undefined;
      this.closing = undefined;
    }
  }
  async execute(
    input: Record<string, unknown>,
    c: ToolContext,
  ): Promise<ToolResult> {
    const parsed = parse(input);
    if (!parsed)
      return textResult(
        "Invalid screen arguments. Direct image output is unsupported.",
        undefined,
        true,
      );
    if (this.stopped)
      return textResult("Stopped. Use /screen-resume.", undefined, true);
    if (this.busy || this.closing) return textResult("Busy", undefined, true);
    const { action, args } = parsed;
    const approved: string[] = [];
    const route = String(args.route ?? "background");
    const guard = this.shared.hasService("guard")
      ? this.shared.service<GuardService>("guard")
      : undefined;
    let effect = "none",
      released = true,
      result = "OK",
      lease = false,
      logged = false,
      committing: string | undefined;
    const record = (phase: "attempt" | "end") =>
      audit(c, action, route, phase, result, approved, effect, released);
    const abort = () => {
      void this.stop("abort");
    };
    const signal = this.controller.signal;
    const active = () => {
      if (signal.aborted) throw Error("Stopped");
    };
    this.busy = true;
    clearTimeout(this.idle);
    c.signal?.addEventListener("abort", abort, { once: true });
    if (c.signal?.aborted) abort();
    try {
      if (action === "close") {
        await this.close();
        return textResult("Closed");
      }
      if (!guard) throw Error("Screen requires guard");
      record("attempt");
      logged = true;
      if (
        containsSecret(input, guard) ||
        guard.holdsSecret(JSON.stringify(input))
      )
        throw Error("PolicyBlocked");
      active();
      const ask = async (title: string, msg: string, ms = 30000) => {
        active();
        if (
          !c.ui.hasUI ||
          !(await answer(
            c.ui.confirm(title, guard.redact(msg).text),
            signal,
            ms,
          ))
        )
          throw Error("ConsentRequired");
        active();
      };
      const request = async <K extends Op>(
        op: K,
        params: Input[K],
      ): Promise<Output[K]> => {
        active();
        const r = await this.backend!.request(op, params, signal);
        active();
        if (!r.ok) {
          effect = r.error.effect;
          released = r.error.released ?? effect === "none";
          if (!released && op === "commit") this.poisoned = true;
          if (
            this.poisoned ||
            [
              "Locked",
              "NoDisplay",
              "RemoteSession",
              "LockUnknown",
              "Protocol",
              "ReleaseUnknown",
              "Timeout",
            ].includes(r.error.code)
          )
            void this.stop("fault");
          throw Error(r.error.code + ": " + r.error.reason);
        }
        return r.data as Output[K];
      };
      if (!this.backend) {
        const b = await this.factory(
          this.shared.configRoot(),
          async (file, a) => {
            active();
            const command = [file, ...a]
              .map((v) =>
                /^[a-zA-Z0-9_./:-]+$/.test(v) ? v : JSON.stringify(v),
              )
              .join(" ");
            const verdict = guard.shellVerdict(command);
            if (verdict.action === "deny") throw Error("ShellDenied");
            if (verdict.action === "ask")
              await ask("Start screen helper?", command);
          },
          (ok) => {
            this.poisoned = !ok;
            void this.stop("fault");
          },
        );
        if (this.stopped) {
          await b.close();
          throw Error("Stopped");
        }
        this.backend = b;
        try {
          const hello = await request("hello", {
            platform: process.platform,
            clientBuild: "1",
          });
          if (hello.platform !== process.platform) {
            void this.stop("fault");
            throw Error("Protocol");
          }
          this.features = new Set(hello.features);
        } catch (error) {
          await this.close();
          throw error;
        }
      }
      const out = (value: unknown) =>
        textResult(guard.redact(JSON.stringify(value)).text);
      const probe = await request("probe", {});
      try {
        demand(probe, action);
      } catch (e) {
        if (!probe.local || !probe.display || probe.lock !== "unlocked")
          void this.stop("fault");
        if (action === "status")
          throw Error((e as Error).message + " " + JSON.stringify(probe), {
            cause: e,
          });
        throw e;
      }
      if (action === "status") return out(probe);
      const allow = async (app: Item) => {
        if (guard.holdsSecret(app.name)) throw Error("PolicyBlocked");
        await this.permissions.allow(app, action, c.ui, signal);
        active();
      };
      const apps = async () =>
        (await request("list", { kind: "apps" })).items.filter((a) => {
          try {
            checkTarget(a);
            return true;
          } catch {
            return false;
          }
        });
      if (action === "list") {
        if (args.kind === "apps") return out({ items: await apps() });
        if (args.kind === "displays")
          return out(await request("list", { kind: "displays" }));
        const app = (await apps()).find((a) => a.key === args.app);
        if (!app) throw Error("PolicyBlocked: provide a verified app key");
        await allow(app);
        const list = await request("list", { kind: "windows", app: app.key });
        return out({
          ...list,
          items: list.items.filter(
            (i) => i.app === app.key && !blocked(i.name),
          ),
        });
      }
      if (action === "open") {
        const name = String(args.name);
        const fits = (a: Item) =>
          [a.name, a.key].some((x) => x.toLowerCase() === name.toLowerCase());
        const candidates = (list: Item[]) =>
          "Ambiguous: name one app key: " +
          JSON.stringify(list.map((a) => ({ key: a.key, name: a.name })));
        const windowsOf = async (app: Item) =>
          (await request("list", { kind: "windows", app: app.key })).items.filter(
            (i) => i.app === app.key && !blocked(i.name),
          );
        const running = (await apps()).filter(fits);
        if (running.length > 1) throw Error(candidates(running));
        let app = running[0];
        if (app) await allow(app);
        let windows = app ? await windowsOf(app) : [];
        let launched = false;
        if (!windows.length) {
          if (!this.features.has("launch"))
            throw Error(
              "LaunchUnsupported: this helper cannot open apps; ask the user to open it",
            );
          const found = app
            ? [app]
            : (await request("find", { name })).items.filter((a) => {
                try {
                  checkTarget(a);
                  return fits(a);
                } catch {
                  return false;
                }
              });
          if (found.length > 1) throw Error(candidates(found));
          if (!found.length) throw Error("NotFound: no app has this exact name or key");
          const chosen = found[0]!;
          app = chosen;
          await allow(chosen);
          await ask(
            "Open this app in the background once?",
            "App: " + promptField(chosen.name) + " (" + chosen.key + ")",
          );
          approved.push("launch");
          launched = (
            await request("launch", {
              app: chosen.key,
              permit: { approved, call: c.toolCallId, epoch: 1, deadlineMs: 30000 },
            })
          ).launched;
          // A new app needs a moment for its first window.
          for (const end = this.now() + 10000; !windows.length && this.now() < end; ) {
            await this.sleep(250, signal);
            windows = await windowsOf(chosen);
          }
        }
        if (args.window !== undefined) {
          windows = windows.filter((w) => w.key === args.window);
          if (windows.length !== 1) throw Error("StaleRef: no such window of this app");
        }
        return out({
          app,
          launched,
          windows,
          ...(windows.length > 1
            ? { next: "Several windows: pass one key as window, or read one with tree" }
            : {}),
        });
      }
      const target = args.target as Target | undefined;
      const win = String(target?.key ?? args.win);
      const find = async () => {
        const list = await request("list", {
          kind: target?.kind === "display" ? "displays" : "windows",
        });
        const hits = list.items.filter((i) => i.key === win);
        if (hits.length !== 1 || blocked(hits[0]!.name))
          throw Error("PolicyBlocked");
        return hits[0]!;
      };
      const item = structuredClone(await find());
      let app: Item | undefined;
      if (target?.kind !== "display") {
        app = (await apps()).find((a) => a.key === item.app);
        if (!app) throw Error("PolicyBlocked");
        await allow(app);
      }
      const permit = (ms: number): Permit => ({
        approved,
        call: c.toolCallId,
        epoch: 1,
        deadlineMs: Math.max(1, Math.floor(ms)),
      });
      if (action === "capture" && target) {
        const display = target.kind === "display";
        const windows: Item[] = [];
        if (display) {
          if (process.platform !== "darwin")
            throw Error(
              "DisplayCaptureUnavailable: requires native window filtering",
            );
          // Only windows listed under an existing app grant are eligible.
          const known = await apps();
          const available = await request("list", { kind: "windows" });
          if (available.partial) throw Error("PolicyBlocked");
          for (const w of available.items) {
            const owner = known.find((a) => a.key === w.app);
            if (!owner || blocked(w.name) || guard.holdsSecret(w.name))
              continue;
            if (!windows.some((existing) => existing.app === w.app))
              await allow(owner);
            windows.push(structuredClone(w));
          }
          if (!windows.length || windows.length > 100)
            throw Error(
              "PolicyBlocked: list permitted windows before a display capture",
            );
        }
        if (guard.holdsSecret(item.name)) throw Error("PolicyBlocked");
        await ask(
          display ? "Capture a display once?" : "Capture once?",
          (display
            ? "Display: visible content of the following approved windows only:\n" +
              windows.map((w) => w.app + " — " + promptField(w.name)).join("\n")
            : "App: " + promptField(app!.name) + " (" + app!.key + ")") +
            "\nUntrusted title: " +
            promptField(item.name) +
            "\n" +
            parametersForApproval(args),
        );
        if (JSON.stringify(item) !== JSON.stringify(await find()))
          throw Error("StaleRef");
        if (display) {
          const current = await request("list", { kind: "windows" });
          if (
            current.partial ||
            windows.some(
              (w) =>
                !current.items.some(
                  (i) => JSON.stringify(w) === JSON.stringify(i),
                ),
            )
          )
            throw Error("StaleRef");
        }
        approved.push("capture");
        const data = await request("capture", {
          ...args,
          target,
          maxPx: Number(args.maxPx ?? 1600),
          permit: permit(30000),
          ...(display ? { windows: windows.map((w) => w.key) } : {}),
        });
        if (data.target.key !== win || data.target.kind !== target.kind)
          throw Error("Protocol");
        const meta = this.frames.remember(data, item, this.now());
        const share =
          c.ui.hasUI &&
          (await answer(
            c.ui.confirm(
              "Share this capture with the model?",
              guard.redact(
                (display ? "Display" : "Untrusted title") +
                  ": " +
                  promptField(item.name) +
                  " via read",
              ).text,
            ),
            signal,
          ));
        active();
        if (!share)
          return out({
            ...meta,
            image: "Not shared. Direct image output is unsupported.",
          });
        const path = this.captures.share(data, c.mode === "rpc" ? process.stdin : undefined);
        return out({
          ...meta,
          path,
          image:
            "Not sent directly. Use read. Text-only models cannot receive images.",
        });
      }
      if (!app) throw Error("PolicyBlocked");
      const remember = (
        gen: string,
        refs: string[],
        nodes: NodeInfo[] = [],
        focused?: string,
      ) =>
        this.generations.set(win, {
          gen,
          app: app!.key,
          refs: new Set(refs),
          nodes: new Map(nodes.map((n) => [n.ref, structuredClone(n)])),
          focused,
        });
      if (action === "menus") {
        const data = await request("menus", { win });
        const items = data.items.filter((i) => !blocked(i.path.join(" ")));
        remember(
          data.gen,
          items.filter((i) => i.enabled).map((i) => i.ref),
        );
        return out({ ...data, items });
      }
      const read = async () => {
        active();
        const r = await request("tree", {
          win,
          maxNodes: Number(args.maxNodes ?? 500),
        });
        const nodes = r.nodes
          .filter((n) => !blocked([n.name, n.role, ...n.states].join(" ")))
          .slice(0, 500);
        const truncated = r.truncated || nodes.length !== r.nodes.length;
        remember(
          r.gen,
          nodes.map((n) => n.ref),
          nodes,
          r.focused,
        );
        this.latched.delete(win);
        const kept = this.readings.get(win) ?? new Map<string, NodeInfo[]>();
        kept.set(r.gen, nodes);
        for (const gen of [...kept.keys()].slice(0, -4)) kept.delete(gen);
        this.readings.set(win, kept);
        return { r, nodes, truncated };
      };
      /** Reads the window until it looks the same for `quietMs`; false when `until` came first. */
      const quiet = async (quietMs: number, until: number) => {
        let seen = look((await read()).nodes);
        let since = this.now();
        while (this.now() - since < quietMs) {
          if (this.now() >= until) return false;
          await this.sleep(Math.min(100, until - this.now()), signal);
          const now = look((await read()).nodes);
          if (now !== seen) [seen, since] = [now, this.now()];
        }
        return true;
      };
      if (action === "tree") {
        if (args.query !== undefined && args.since !== undefined)
          throw Error("InvalidArguments: use query or since, not both");
        const base =
          args.since === undefined
            ? undefined
            : this.readings.get(win)?.get(String(args.since));
        const { r, nodes, truncated } = await read();
        if (args.query !== undefined)
          return out({ ...r, nodes: matching(nodes, String(args.query)), truncated, query: args.query });
        if (args.since === undefined) return out({ ...r, nodes, truncated });
        const change = !base
          ? { fallback: "unknown_generation" }
          : truncated
            ? { fallback: "truncated" }
            : diff(base, nodes);
        return out(
          "diff" in change
            ? { gen: r.gen, since: args.since, focused: r.focused, truncated, diff: change.diff }
            : { ...r, nodes, truncated, diffFallback: change.fallback },
        );
      }
      if (action === "wait") {
        const started = this.now();
        const end = started + Number(args.timeoutMs ?? 10000);
        if (args.state === "quiet") {
          if (!(await quiet(Number(args.quietMs ?? 500), end))) throw Error("Timeout");
          const latest = this.generations.get(win)!;
          return out({ gen: latest.gen, state: "quiet", waitedMs: Math.round(this.now() - started) });
        }
        if (args.name === undefined || args.role === undefined)
          throw Error("InvalidArguments: wait for " + String(args.state) + " needs name and role");
        for (;;) {
          const { r, nodes, truncated } = await read();
          if (this.now() >= end) throw Error("Timeout");
          const found = nodes.find(
            (n) =>
              n.name === args.name &&
              n.role === args.role &&
              (["present", "absent"].includes(String(args.state)) ||
                n.states.includes(String(args.state))),
          );
          if (args.state === "absent" ? !found && !truncated : found)
            return out({ gen: r.gen, ref: found?.ref, state: args.state });
          await this.sleep(Math.min(100, end - this.now()), signal);
          if (this.now() >= end) throw Error("Timeout");
        }
      }
      const old = this.generations.get(win);
      if (!old || old.gen !== args.gen || old.app !== app.key)
        throw Error("StaleRef");
      if (action === "locate") {
        const p = args.point as Point;
        this.frames.check(p, item, this.now());
        const r = await request("locate", { win, gen: old.gen, point: p });
        if (!old.refs.has(r.ref)) throw Error("StaleRef");
        return out(r);
      }
      if (this.latched.has(win))
        throw Error(
          "ObserveRequired: the last input in this window was not confirmed; read it again with tree first",
        );
      if (
        action === "capture" ||
        !mutations.includes(action) ||
        !old.refs.has(String(args.ref))
      )
        throw Error("StaleRef");
      const intent = { action, ...args, route } as Intent;
      const points = ["point", "from", "to"].flatMap((k) =>
        intent.params[k] ? [intent.params[k] as Point] : [],
      );
      const node = old.nodes.get(intent.ref);
      if (action === "action") {
        if (!this.features.has("named-action"))
          throw Error("Unsupported: this helper performs no named element actions");
        if (!node?.actions.includes(String(intent.params.name)))
          throw Error(
            "Unsupported: the element offers " +
              JSON.stringify(node?.actions ?? []) +
              "; pick one of its actions",
          );
      }
      if (
        action === "click" &&
        (Number(intent.params.count ?? 1) !== 1 ||
          (intent.params.button ?? "left") !== "left") &&
        !this.features.has("click-buttons")
      )
        throw Error("Unsupported: this helper clicks once with the left button only");
      for (const p of points) this.frames.check(p, item, this.now());
      const start = this.now();
      const inspected = await request("inspect", { intent });
      if (inspected.app !== app.key || guard.holdsSecret(inspected.name))
        throw Error("PolicyBlocked");
      const typing = action === "type" || action === "chord";
      if (
        typing &&
        (inspected.focused === false ||
          (old.focused && old.focused !== intent.ref))
      )
        throw Error("FocusChanged");
      const drag = async () => {
        if (action !== "drag") return;
        for (const point of points) {
          const hit = await request("locate", { win, gen: old.gen, point });
          if (hit.ref !== intent.ref) throw Error("StaleFrame");
        }
      };
      await drag();
      const consequential = classify(intent, inspected, node?.value);
      const remaining = () =>
        start + Math.min(30000, inspected.expiresMs) - this.now();
      const summary = [
        "App: " + app.key + " " + promptField(app.name),
        "Action: " + action,
        "Untrusted window: " + promptField(item.name),
        "Control: " +
          promptField(inspected.role) +
          " " +
          promptField(inspected.name),
        ...(inspected.path ?? []).map((part) => "Menu: " + promptField(part)),
        parametersForApproval(intent.params),
      ].join("\n");
      if (route === "foreground") {
        await ask("Bring forward once?", summary, remaining());
        approved.push("front");
      }
      if (consequential) {
        await ask("Confirm this action once?", summary, remaining());
        approved.push("consequence");
      }
      // While the person works in the target app, a background input waits for them if the settings say so.
      let paused: string | undefined;
      if (
        route === "background" &&
        this.shared.settings<{ intervention?: string }>("screen").intervention === "pause"
      ) {
        if (!this.features.has("in-use"))
          throw Error(
            "InterventionUnavailable: this helper cannot tell whether the person uses the app; set screen.intervention to continue",
          );
        for (let busy = inspected.inUse === true; busy; ) {
          if (remaining() <= 1000)
            throw Error("UserActive: the person is working in this app; try again when they have left it");
          await this.sleep(500, signal);
          const again = await request("inspect", { intent });
          if (again.app !== inspected.app || again.name !== inspected.name || again.role !== inspected.role)
            throw Error("StaleRef");
          busy = again.inUse === true;
          paused = again.ticket;
        }
      }
      if (remaining() <= 0) throw Error("ConsentRequired");
      if (uncertain) throw Error("ReleaseUnknown");
      if (occupied) throw Error("Busy");
      occupied = true;
      lease = true;
      const current = await find();
      if (current.app !== item.app || current.name !== item.name)
        throw Error("StaleRef");
      for (const p of points) this.frames.check(p, current, this.now());
      await drag();
      // A helper owns the actual input loop. Re-inspect after approval; the
      // fresh ticket replaces the old one and must describe the same control.
      let ticket = paused ?? inspected.ticket;
      if (typing || action === "drag" || action === "set") {
        const fresh = await request("inspect", { intent });
        if (
          typing &&
          (fresh.focused === false || fresh.focused !== inspected.focused)
        )
          throw Error("FocusChanged");
        if (
          fresh.app !== inspected.app ||
          fresh.role !== inspected.role ||
          fresh.name !== inspected.name ||
          classify(intent, fresh, node?.value) !== consequential
        )
          throw Error("StaleRef");
        ticket = fresh.ticket;
      }
      this.frames.clear();
      if (remaining() <= 0) throw Error("ConsentRequired");
      effect = "unknown";
      released = false;
      committing = win;
      this.latched.add(win);
      const receipt = await request("commit", {
        ticket,
        permit: permit(remaining()),
      });
      released = receipt.released;
      if (
        !released ||
        receipt.route !== route ||
        (route === "background" && receipt.focusChanges !== 0) ||
        !receipt.restored
      ) {
        this.poisoned = !released;
        void this.stop("fault");
        throw Error(
          !released
            ? "ReleaseUnknown"
            : !receipt.restored
              ? "RestoreFailed"
              : "FocusChanged",
        );
      }
      if (receipt.observed !== inspected.proof) throw Error("Unconfirmed");
      effect = "confirmed";
      this.latched.delete(win);
      const keys = action === "chord" ? (intent.params.keys as string[]) : [];
      if (
        keys.length === 1 &&
        /^(enter|return)$/i.test(keys[0]!) &&
        /text|field|combo|search|url|address/i.test(`${inspected.role} ${node?.role ?? ""}`)
      ) {
        // Return in an address field starts a page; give it up to 2 seconds to come.
        const settled = await quiet(300, this.now() + 2000);
        return out({ ...receipt, gen: this.generations.get(win)!.gen, settled });
      }
      return out(receipt);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Screen unavailable";
      result = /^[A-Za-z]{1,32}(?=:|$)/.exec(message)?.[0] ?? "Refused";
      const note =
        committing && (effect === "partial" || effect === "unknown") ? mayHaveArrived : "";
      if (committing && effect === "none") this.latched.delete(committing);
      if (committing && /\bRestoreFailed\b/.test(message)) this.tell(c, notReturned);
      const held = this.stopped && !(await this.stop("fault"));
      if (held || result === "ReleaseUnknown") this.tell(c, stillDown);
      if (held) {
        released = false;
        result = "ReleaseUnknown";
        return textResult(
          "ReleaseUnknown: check held keys and buttons before resuming." + note,
          undefined,
          true,
        );
      }
      return textResult(
        guard ? guard.redact(message).text + note : "Screen requires guard",
        undefined,
        true,
      );
    } finally {
      if (lease) {
        if (!released) {
          this.poisoned = true;
          uncertain = true;
        }
        occupied = false;
      }
      this.busy = false;
      c.signal?.removeEventListener("abort", abort);
      if (logged)
        try {
          record("end");
        } catch {
          void this.stop("fault");
        }
      if (this.backend && !this.stopped) {
        this.idle = setTimeout(() => {
          void this.close().catch(() => {});
        }, 60000);
        this.idle.unref();
      }
    }
  }
}
