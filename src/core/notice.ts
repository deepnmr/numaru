import type { Context } from "../contract.ts";

/** A run that answers once and ends: `nmr -p`, with text or JSON output. It has no screen to show a notice on. */
export const oneShot = (context: Context): boolean => context.mode === "print" || context.mode === "json";

/** Shows a warning where the person will see it: on the screen, or on stderr when the run has none. */
export function warn(context: Context, text: string): void {
  if (oneShot(context)) process.stderr.write(`numaru: ${text}\n`);
  else context.ui.notify(text, "warning");
}
