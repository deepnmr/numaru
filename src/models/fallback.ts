import type { ChildResult, ModelRef } from "../contract.ts";
import type { BlockReason, TaskAttempt, TaskOutcome } from "../services.ts";
import { redactSecrets } from "../core/secrets.ts";

export function blockReason(error: string): BlockReason | undefined {
  if (
    /abort|cancelled|canceled|context.{0,20}(overflow|length|limit)|tool.{0,12}(error|failed)/i.test(
      error,
    )
  )
    return undefined;
  if (
    /\b(401|403)\b|invalid.{0,12}(api.?key|key)|unauthorized|authentication/i.test(
      error,
    )
  )
    return "auth";
  if (/\b429\b|quota|rate.?limit|usage.?limit|too many requests/i.test(error))
    return "rate_limit";
  if (/\b5\d\d\b|internal server error|service unavailable/i.test(error))
    return "server_error";
  if (
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|socket hang up/i.test(error)
  )
    return "connection";
  return undefined;
}

type Outcome = Pick<
  TaskOutcome,
  | "state"
  | "text"
  | "error"
  | "requested"
  | "answered"
  | "fallback"
  | "attempts"
>;
type Answer = Pick<ChildResult, "state" | "text" | "error" | "model">;

export async function fallback(
  chain: readonly ModelRef[],
  available: readonly ModelRef[],
  attempt: (model: ModelRef | undefined) => Promise<Answer>,
  strict = false,
): Promise<Outcome> {
  const requested = chain[0];
  const attempts: TaskAttempt[] = [];
  for (const model of chain.length === 0 ? [undefined] : chain) {
    if (
      model !== undefined &&
      !available.some(
        (candidate) =>
          candidate.provider === model.provider && candidate.id === model.id,
      )
    ) {
      attempts.push({
        model,
        reason: "unavailable",
        error: "Model is unavailable in this session.",
      });
      continue;
    }
    const result = await attempt(model);
    if (result.error !== undefined)
      result.error = redactSecrets(result.error).text.slice(0, 1024);
    const reason =
      result.state === "failed" ? blockReason(result.error ?? "") : undefined;
    if (model !== undefined)
      attempts.push({ model, reason, error: result.error });
    const answered = result.model;
    const changed =
      requested !== undefined &&
      answered !== undefined &&
      (requested.provider !== answered.provider ||
        requested.id !== answered.id);
    if (result.state === "completed" || reason === undefined) {
      return {
        state: strict && changed ? "failed" : result.state,
        text: result.text,
        error:
          strict && changed
            ? "Strict model: the answering model differs from the requested model."
            : result.error,
        requested,
        answered,
        fallback: changed,
        attempts,
      };
    }
  }
  return {
    state: "failed",
    text: "",
    error: attempts
      .map(
        (item) =>
          `${item.model.provider}/${item.model.id}: ${item.reason}: ${item.error}`,
      )
      .join("\n"),
    requested,
    answered: undefined,
    fallback: false,
    attempts,
  };
}
