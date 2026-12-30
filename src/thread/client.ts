// The way in for programs that are no session themselves: `nmr thread`, connecting programs, and layers above numaru.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../core/private-files.ts";
import type { ThreadOutcome, ThreadsService } from "../services.ts";
import type { Store } from "./db.ts";
import { answer, fail } from "./errors.ts";
import { createGateway } from "./gateway.ts";
import type { Followed, FollowInput, Shown } from "./follow.ts";
import { events, requestKinds, type BindInput, type Event, type RequestKind } from "./relay.ts";

export interface ClientOptions {
  agentDir: string;
  cwd: () => string;
  uid: number;
  user: string;
  store: Store;
  /** Whether a message starts a closed session without a terminal again. Default: the setting thread.wake. */
  wakes?: () => boolean;
}
/** The setting thread.wake, read the way a program without a session can. */
export function wakeSetting(agentDir: string): boolean {
  try {
    const stored: unknown = JSON.parse(readFileSync(join(agentDir, "layer-data", "numaru", "settings.json"), "utf8"));
    return !(isRecord(stored) && isRecord(stored.thread) && stored.thread.wake === false);
  } catch {
    return true;
  }
}
/** What `ThreadsService` does not name yet. */
export interface Following {
  follow(input: FollowInput, show: (event: Shown) => void, signal?: AbortSignal): Promise<ThreadOutcome<Followed>>;
}
export function createClient({ agentDir, cwd, uid, user, store, wakes = () => wakeSetting(agentDir) }: ClientOptions): ThreadsService & Following {
  const principal = `cli:${uid}`;
  const gateway = createGateway({ agentDir, store, caller: () => ({ principal, actor: user, cwd: cwd() }), wakes });
  const { relay } = gateway;
  return {
    list: (input = {}) => answer(() => gateway.list(input)),
    read: (input, signal) => answer(() => gateway.read(input, signal)),
    follow: (input, show, signal) => answer(() => gateway.follow(input, show, signal)),
    send: (input) =>
      answer(async () => {
        const { binding_id, thread, author, mode, text, idempotency_key, collapse_key } = input;
        if (binding_id === undefined) {
          if (author) return fail("invalid_arguments", "Only a message through a binding has an author.");
          if (thread === undefined) return fail("invalid_arguments", "Name the session or a binding.");
          if (collapse_key !== undefined && (collapse_key.length < 1 || collapse_key.length > 200)) return fail("invalid_arguments", "A collapse_key has 1 to 200 characters.");
          return gateway.send({ thread, message: text, delivery: mode, expected_turn_id: input.expected_turn_id, all_scope: input.all_scope, idempotency_key, collapse_key });
        }
        if (collapse_key !== undefined) return fail("invalid_arguments", "A message through a binding has no collapse_key.");
        if (thread !== undefined) {
          const { session_durable_id: owner } = await relay.binding(binding_id);
          if (owner !== thread && owner !== (await gateway.sessionId(thread, input.all_scope))) return fail("invalid_arguments", "The binding leads to another session.", { binding_id, session: owner });
        }
        return relay.inbound(binding_id, idempotency_key ?? crypto.randomUUID(), text, { author, mode });
      }),
    interrupt: (input) => answer(() => gateway.interrupt(input)),
    close: (input) => answer(() => gateway.close(input)),
    retract: (input) => answer(() => gateway.retract(input)),
    archive: (input) => answer(() => gateway.archive(input)),
    bind: ({ session, all_scope, idempotency_key, ...binding }) => answer(async () => relay.bind(principal, await gateway.sessionId(session, all_scope), binding as BindInput, idempotency_key)),
    unbind: (input) => answer(async () => relay.unbind(principal, input.binding_id, input.expected_revision, input.idempotency_key)),
    rebind: (input) => answer(async () => relay.rebind(principal, input.binding_id, input.expected_revision, await gateway.sessionId(input.session, input.all_scope), input.idempotency_key)),
    bindings: ({ session, all_scope, cursor, limit, ...filter } = {}) =>
      answer(async () => relay.bindings({ ...filter, ...(session === undefined ? {} : { session: await gateway.sessionId(session, all_scope) }) }, cursor, limit)),
    report: (input) =>
      answer(async () => {
        if (!(events as readonly string[]).includes(input.kind)) return fail("invalid_arguments", `kind must be one of: ${events.join(", ")}.`);
        if (input.request_kind !== undefined && !(requestKinds as readonly string[]).includes(input.request_kind)) return fail("invalid_arguments", `request_kind must be one of: ${requestKinds.join(", ")}.`);
        const session = await gateway.sessionId(input.session, input.all_scope);
        const { binding_id, text, request_id } = input;
        const reported = await relay.report(principal, { session, binding_id, event: input.kind as Event, text, request_id, request_kind: input.request_kind as RequestKind | undefined }, input.idempotency_key);
        // A running session has to learn of the promise before its work ends. Otherwise it finds it at its next start.
        if (reported.kind === "ok" && reported.armed) await gateway.wake(session);
        return reported;
      }),
    outbox: (input) => answer(() => relay.outbox(input.binding_id, input.after_cursor, input.limit)),
    ack: (input) => answer(async () => relay.ack(input.binding_id, input.cursor, input.provider_message_id)),
    answer: (input) => answer(() => relay.answer(input.binding_id, input.reply_token, input.answer, input.author)),
    answerQuestion: (input) => answer(() => gateway.answer({ thread: input.session, all_scope: input.all_scope, request_id: input.request_id, text: input.answer, person: input.person })),
  };
}
