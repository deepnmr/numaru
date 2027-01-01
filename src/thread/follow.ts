// Following a session live from outside: one reader at a time on the session's socket, until its turn ends or, when asked,
// until it closes. A session that starts again, or that another process takes over, is followed on with a fresh state.
import { withCallSignal } from "../core/call-signal.ts";
import { openStream, Refused, type Address, type Info, type Opened } from "./endpoint.ts";
import { fail, Refusal, type Outcome } from "./errors.ts";
import * as limits from "./limits.ts";
import type { FollowEvent } from "./watch.ts";

export interface FollowInput {
  thread: string;
  all_scope?: boolean | undefined;
  /** Go on after the turn, until the session closes. */
  until_closed?: boolean | undefined;
  wait_ms?: number | undefined;
}
/** start: the first state. restart: the session came back after it went away. taken_over: another process holds it now. */
export type Shown = Exclude<FollowEvent, { event: "state" }> | ({ event: "state"; cause: "start" | "restart" | "taken_over" } & Info);
export interface Followed {
  thread_id: string;
  end: "turn_ended" | "closed" | "timeout" | "cancelled";
  turn_id?: string;
  /** How the turn ended; unknown when it ended while the session was away. */
  outcome?: string;
  /** Events the reader missed because it was too slow. */
  dropped: number;
  reconnects: number;
}
export interface FollowPorts {
  /** The session the address names, open or not, with the refusals of thread_read. */
  find(input: { thread: string; all_scope?: boolean | undefined }): Promise<{ thread_id: string; address?: Address | undefined; info?: Info | undefined }>;
  /** Where the store says the session answers now. */
  holder(id: string): Promise<Address | undefined>;
  gapMs?: number;
  quietMs?: number;
  lookMs?: number;
}
type Ending = { how: "full" | "stopped" | "unreachable" | "lost"; reached: boolean } | { how: "moved"; to: Address; reached: true } | { how: "closed"; reason: string; reached: true };

/** A timer set for longer than this fires at once. */
const longestTimerMs = 2 ** 31 - 1;

const sameAddress = (one: Address | undefined, other: Address | undefined) => one?.socket === other?.socket && one?.secret === other?.secret;
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const go = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", go);
      done();
    };
    const timer = setTimeout(go, ms);
    signal.addEventListener("abort", go, { once: true });
  });

export async function follow(ports: FollowPorts, input: FollowInput, show: (event: Shown) => void, signal?: AbortSignal): Promise<Outcome<Followed>> {
  const { gapMs = limits.followGapMs, quietMs = limits.waitQuietMs, lookMs = limits.followLookMs } = ports;
  let id = input.thread;
  const most = input.wait_ms ?? (input.until_closed ? undefined : limits.followMostMs);
  const stop = new AbortController();
  const quit = () => stop.abort();
  if (signal?.aborted || most === 0) quit();
  signal?.addEventListener("abort", quit, { once: true });
  const timer = most === undefined ? undefined : setTimeout(quit, Math.min(most, longestTimerMs));
  let cause: "start" | "restart" | "taken_over" = "start";
  let turn: string | undefined;
  let dropped = 0;
  let reconnects = 0;
  let result: Omit<Followed, "thread_id" | "dropped" | "reconnects"> | undefined;
  const done = (end: Followed["end"], turn_id?: string, outcome?: string) => {
    result ??= { end, ...(turn_id === undefined ? {} : { turn_id }), ...(outcome === undefined ? {} : { outcome }) };
    stop.abort();
  };
  // Cancel socket probes and store waits, but don't depend on every port honouring cancellation.
  async function lookup<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (stop.signal.aborted) return undefined;
    const stopped = Promise.withResolvers<undefined>();
    const cancel = () => stopped.resolve(undefined);
    stop.signal.addEventListener("abort", cancel, { once: true });
    try {
      return await Promise.race([stopped.promise, withCallSignal(stop.signal, work)]);
    } finally {
      stop.signal.removeEventListener("abort", cancel);
    }
  }
  const holder = () => lookup(() => ports.holder(id)).catch(() => undefined);
  const take = (event: FollowEvent) => {
    if (stop.signal.aborted) return;
    if (event.event === "overflow") dropped += event.dropped;
    if (event.event === "turn_start") turn = event.turn_id;
    show(event as Shown);
    if (event.event === "turn_end" && !input.until_closed) done("turn_ended", event.turn_id, event.outcome);
  };
  const begin = (state: Info) => {
    show({ ...state, event: "state", cause });
    if (cause !== "start") reconnects++;
    // The turn that was followed is not the session's any more: it ended while the reader was away.
    if (turn !== undefined && !input.until_closed && (state.phase === "idle" || state.turn_id !== turn)) return done("turn_ended", turn, "unknown");
    if (state.phase !== "idle") turn = state.turn_id;
  };

  async function connection(at: Address): Promise<Ending> {
    const early: FollowEvent[] = [];
    let ready = false;
    let closed: string | undefined;
    const arrive = (raw: unknown) => {
      const event = raw as FollowEvent;
      if (!ready) return void early.push(event);
      if (event.event === "closed") closed = event.reason;
      take(event);
    };
    let opened: Opened<Info>;
    try {
      opened = await openStream<Info>(at, "follow", { thread_id: id }, arrive, limits.requestMs, stop.signal);
    } catch (error) {
      return { how: error instanceof Refused && error.reason === "too_many_followers" ? "full" : "unreachable", reached: false };
    }
    const over = new AbortController();
    const end = () => over.abort();
    stop.signal.addEventListener("abort", end, { once: true });
    void opened.ended.then(end);
    try {
      if (stop.signal.aborted) return { how: "stopped", reached: true };
      // Events that came with the first answer wait until the state is shown.
      begin(opened.first);
      ready = true;
      for (const event of early.splice(0)) arrive(event);
      while (!over.signal.aborted && closed === undefined) {
        await pause(lookMs, over.signal);
        if (over.signal.aborted || closed !== undefined) break;
        const now = await holder();
        if (now && !sameAddress(now, at)) return { how: "moved", to: now, reached: true };
      }
    } finally {
      stop.signal.removeEventListener("abort", end);
      opened.close();
    }
    if (stop.signal.aborted) return { how: "stopped", reached: true };
    return closed === undefined ? { how: "lost", reached: true } : { how: "closed", reason: closed, reached: true };
  }
  async function back(ms: number, left: Address): Promise<Address | undefined> {
    for (const until = Date.now() + ms; !stop.signal.aborted; await pause(limits.waitLookMs, stop.signal)) {
      const found = await holder();
      if (found && !sameAddress(found, left)) return found;
      if (Date.now() >= until) return undefined;
    }
    return undefined;
  }

  try {
    const entry = await lookup(() => ports.find(input));
    if (!entry || stop.signal.aborted) return { kind: "ok", thread_id: id, end: signal?.aborted ? "cancelled" : "timeout", dropped, reconnects };
    id = entry.thread_id;
    if (!entry.address || !entry.info) throw new Refusal("not_resumable", `Session ${id} is not open, so there is nothing to follow.`, { thread_id: id }, "Read what it said with nmr thread read.");
    if (entry.info.phase !== "idle") turn = entry.info.turn_id;
    let address: Address = entry.address;
    let away: number | undefined;
    while (!stop.signal.aborted) {
      const ending = await connection(address);
      if (stop.signal.aborted) break;
      if (ending.how === "full") return fail("overloaded", `Session ${id} has ${limits.followersMost} readers already.`, { thread_id: id }, "Stop another reader of it, then follow again.");
      if (ending.how === "stopped") break;
      if (ending.how === "moved") {
        address = ending.to;
        cause = "taken_over";
        away = undefined;
        continue;
      }
      if (ending.reached) away = undefined;
      away ??= Date.now();
      // After a close, another process that has the session open takes it up within a moment; after a crash or a reload
      // the session may start again.
      const patience = ending.how === "closed" && ending.reason !== "reload" ? quietMs : gapMs;
      const next = await back(Math.max(0, away + patience - Date.now()), address);
      if (stop.signal.aborted) break;
      if (next) {
        address = next;
        cause = "restart";
        continue;
      }
      if (ending.how === "closed") {
        done("closed");
        break;
      }
      return fail("host_unavailable", `Session ${id} went away without closing and did not come back within ${Math.round(gapMs / 1000)} s.`, { thread_id: id }, "Look at nmr thread list, then follow it again.");
    }
    result ??= { end: signal?.aborted ? "cancelled" : "timeout" };
    return { kind: "ok", thread_id: id, ...result, dropped, reconnects };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", quit);
    stop.abort();
  }
}
