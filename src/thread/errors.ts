// Outcomes are data: whoever calls gets a code to act on and a sentence that says what to do next.
export type Code =
  | "invalid_arguments"
  | "caller_context_missing"
  | "not_found"
  | "ambiguous_target"
  | "scope_denied"
  | "name_conflict"
  | "not_resumable"
  | "turn_conflict"
  | "not_steerable"
  | "message_too_large"
  | "queue_full"
  | "cursor_invalid"
  | "cursor_stale"
  | "idempotency_conflict"
  | "idempotency_in_progress"
  | "idempotency_uncertain"
  | "unsupported"
  | "overloaded"
  | "host_unavailable"
  | "internal_error"
  | "model_not_found"
  | "model_ambiguous"
  | "thinking_level_unsupported"
  | "loop_detected"
  | "binding_conflict"
  | "binding_mismatch"
  | "binding_inactive"
  | "stale_revision"
  | "stale_token"
  | "already_answered"
  | "answer_in_progress";

export interface Failure {
  kind: "error";
  error: { code: Code; message: string; next_action: string; details?: Record<string, unknown> };
}
export type Outcome<T> = ({ kind: "ok" } & T) | Failure;

const next: Partial<Record<Code, string>> = {
  loop_detected: "Do not pass this on. The session that wrote to you reads your answer with thread op read; a chat gets it through thread_relay op report.",
  overloaded: "Wait a moment, then send again.",
  queue_full: "Wait until the session has taken its waiting messages.",
  idempotency_conflict: "Use a new idempotency_key for a different call.",
  idempotency_in_progress: "Wait for the first call to finish.",
  idempotency_uncertain: "Read the target session before you decide to send again. Nothing is sent twice by itself.",
  turn_conflict: "Read the session again and use its present turn id, or send with delivery auto.",
  not_steerable: "Send with delivery auto or follow_up. Only a running turn can be steered.",
  not_resumable: "Nothing runs this session now. Send it a message for its next start, or try again when it is open.",
  scope_denied: "Set all_scope when the user asked for a session outside this workspace.",
  binding_conflict: "Find the holder with thread_relay op bindings, then rebind or unbind it with its revision.",
  binding_mismatch: "Answer through the binding that asked. The question is still open.",
  binding_inactive: "Bind the chat again.",
  stale_revision: "Look up the present revision with thread_relay op bindings.",
  stale_token: "The question belongs to an earlier state of the session. Wait until it asks again.",
  already_answered: "Nothing is left to do for this question.",
  answer_in_progress: "Try again in a moment: another answer is on its way and may still fail.",
  cursor_invalid: "Read again without this cursor.",
  cursor_stale: "The conversation went on. Read again without a cursor.",
  host_unavailable: "Try again when the session is running.",
  message_too_large: "Write the text to a file and send its path.",
};

export function fail(code: Code, message: string, details?: Record<string, unknown>, action?: string): Failure {
  return {
    kind: "error",
    error: { code, message, next_action: action ?? next[code] ?? "Look at thread op list, correct the call and try again.", ...(details ? { details } : {}) },
  };
}

/** Thrown inside a transaction to undo it and answer with a failure. */
export class Refusal extends Error {
  failure: Failure;
  constructor(code: Code, message: string, details?: Record<string, unknown>, action?: string) {
    super(message);
    this.failure = fail(code, message, details, action);
  }
}
/** Another process kept the write lock past the limit; nothing was changed. */
export class LockWait extends Error {}

/** Turns what a call threw into an answer. */
export async function answer<T>(work: () => Promise<T>): Promise<T | Failure> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refusal) return error.failure;
    if (error instanceof LockWait) return fail("overloaded", error.message, { budget: "store_lock" });
    return fail("internal_error", error instanceof Error ? error.message : String(error));
  }
}
