// The abort signal of the tool call at work. A tool runs its work inside `withCallSignal`, and every wait deep inside it,
// for a lock or a socket, reads the signal from here, so a cancelled call has nothing left to wait for.
import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<AbortSignal | undefined>();

/**
 * Work started by the call and still waiting after it returned, such as a timer of a scheduler, sees a signal that
 * aborts only while the call runs: a tool gets the signal of the whole run, which may abort long after the call.
 */
export async function withCallSignal<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (!signal) return scope.run(undefined, work);
  const call = new AbortController();
  const abort = () => call.abort(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    return await scope.run(call.signal, work);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export const callSignal = (): AbortSignal | undefined => scope.getStore();

/** Work that a call starts and that outlives it, such as a retry in the background, must not end with the call. */
export const outsideCall = <T>(work: () => T): T => scope.exit(work);
