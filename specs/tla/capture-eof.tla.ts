// One RPC session. Host teardown may delay session_shutdown indefinitely.
let shared = false;
let eof = false;
let disposed = false;
let killed = false;

// Captures.share after the consent await, including late approval.
export function approve() {
  if (disposed || killed || eof) return;
  shared = true;
}

// RPC stdin end starts engine shutdown, not necessarily layer disposal.
export function endInput() {
  if (eof || killed) return;
  eof = true;
  shared = false;
}

// Screen's session_shutdown handler, if the engine reaches it.
export function dispose() {
  if (!eof || killed) return;
  disposed = true;
  shared = false;
}

// RPC client's close deadline.
export function forceExit() {
  if (!eof) return;
  killed = true;
}

export const noOrphan = () => !killed || !shared;
