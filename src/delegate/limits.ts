// Usage limits that one task of the session found spent, kept for the tasks after it: they start on the first model
// that is not known to be spent instead of asking a spent one again.
import type { ModelRef } from "../contract.ts";
import type { LimitScope, TaskAttempt } from "../services.ts";

/** How long a spent limit is kept when the provider names no time when it resets. */
export const rememberMs = 60 * 60_000;
const resetsAt = /\bresets?\s+(?:at\s+)?(\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)/i;
/** Claude models share a limit by family; other models have their own. */
const families = /opus|sonnet|haiku|fable|mythos/i;
const familyOf = ({ provider, id }: ModelRef) => `${provider}/${families.exec(id)?.[0].toLowerCase() ?? id}`;
/** Attempts that asked no model: passed over within the task, or by this memory. */
const passedOver = /^(?:Not tried|Skipped): /;
const accountClosed = /^Not tried: the account at /;

export interface SpentLimits {
  /** Why the model is not asked now, or undefined. */
  spent(model: ModelRef): string | undefined;
  /** Takes in what the attempts of a finished task found. */
  settle(attempts: readonly TaskAttempt[]): void;
  /** Notes one spent limit. */
  note(model: ModelRef, scope: LimitScope, error: string): void;
  /** The chain without its spent models, and an attempt for each one passed over. */
  route(chain: readonly ModelRef[]): { usable: ModelRef[]; skipped: TaskAttempt[] };
}

export function spentLimits(now: () => number = Date.now): SpentLimits {
  const kept = new Map<string, { until: number; error: string }>();
  const live = (key: string) => {
    const entry = kept.get(key);
    if (entry && entry.until <= now()) kept.delete(key);
    return entry && entry.until > now() ? entry : undefined;
  };
  const found = (model: ModelRef) => live(model.provider) ?? live(familyOf(model));
  const note = (model: ModelRef, scope: LimitScope, error: string) => {
    const reset = Date.parse(resetsAt.exec(error)?.[1] ?? "");
    kept.set(scope === "account" ? model.provider : familyOf(model), { until: Number.isFinite(reset) ? reset : now() + rememberMs, error: error.slice(0, 300) });
  };
  const spent = (model: ModelRef) => {
    const entry = found(model);
    return entry && `Skipped: an earlier task of this session found this usage limit spent, until ${new Date(entry.until).toISOString()}: ${entry.error}`;
  };
  return {
    spent,
    note,
    settle(attempts) {
      for (const { model, limit, error } of attempts)
        // An unclear limit binds the model's family until a second one shows that it is the whole account's.
        if (limit && error && !passedOver.test(error)) note(model, limit === "account" ? "account" : "model", error);
      for (const { model, limit, error } of attempts)
        if (limit === "account" && error && accountClosed.test(error)) {
          const cause = attempts.findLast((item) => item.model.provider === model.provider && item.limit && item.error && !passedOver.test(item.error));
          note(model, "account", cause?.error ?? error);
        }
    },
    route(chain) {
      const usable: ModelRef[] = [];
      const skipped: TaskAttempt[] = [];
      for (const model of chain) {
        const why = spent(model);
        if (why === undefined) usable.push(model);
        else skipped.push({ model, reason: "rate_limit", limit: live(model.provider) ? "account" : "model", error: why });
      }
      return { usable, skipped };
    },
  };
}
