import { loginFailure } from "./auth.ts";
import type { ChildResult, ModelRef } from "../contract.ts";
import type { BlockReason, TaskAttempt, TaskOutcome } from "../services.ts";
import { redactSecrets } from "../core/secrets.ts";

/** The provider does not serve this model: the wordings of OpenAI, gateways, Anthropic, Google and opencodex. */
const notServed =
  /\bmodel_not_found\b|\bunknown provider for model\b|\bthe model\s+[`'"]?[\w.:/-]+[`'"]?\s+does not exist\b|\bnot_found_error\b[^}]{0,120}?\bmodel:\s*[\w.:/-]|\bmodels\/[\w.:-]+ is not found\b|\bmodel is not (available|supported)\b/i;
/** An engine refuses to start a session that the window of the model cannot hold. */
const refusedStart = /context window \d+ tokens is \d+ tokens short of the \d+-token minimum/i;
const tooLarge =
  /context.{0,20}(overflow|length|limit|window)|prompt (is )?too long|request_too_large|input is too long|input token count.*exceeds|maximum prompt length|exceeded model token limit|reduce the length of the messages/i;

/** The login itself was refused, or there is none. A proxy that wants a login says nothing about the provider. */
const loginRefused =
  /\b401\b|unauthori[sz]ed|invalid_grant|oauth refresh failed|oauth session expired|failed to authenticate|subscription is required|(invalid|incorrect) api.?key|(?<!proxy[ _-])authentication[ _](failed|error)|oauth token was rejected|\bsession expired\b[^.]*\.\s*run\s+\W?\/login\b/i;
const loginMissing =
  /\bno api key (found |provided )?for\b|\bnot logged in\b|\bno ([\w-]+ ){0,3}accounts?( configured\b|:)|\bno [\w-]+ access token\b|\bhas no credentials\b|\bno credentials resolved for provider\b|\baccount '[^'\n]*' for [\w-]+ is not configured\b/i;
const loginWanted = /\b(access token|(?<!proxy[ _-])authentication) is required\b|(?<!proxy[ _-])authentication[ _]required/i;

/**
 * Why a failed answer moves the request on to the next model, else undefined.
 * `untouched`: the model had neither written nor called a tool. Only then may a request that is too large for it start
 * over with another one; later the same error means a long piece of work, which must not be done twice.
 */
export function blockReason(error: string, untouched = false): BlockReason | undefined {
  if (notServed.test(error)) return "model_not_found";
  if (refusedStart.test(error)) return "context_too_small";
  if (/abort|cancelled|canceled|tool.{0,12}(error|failed)/i.test(error)) return undefined;
  if (loginFailure(error) === "temporary") return "connection";
  if (tooLarge.test(error)) return untouched ? "context_too_small" : undefined;
  if (
    /\b(401|403)\b|invalid.{0,12}(api.?key|key)|authentication/i.test(error) ||
    [loginRefused, loginMissing, loginWanted].some((kind) => kind.test(error))
  )
    return "auth";
  // Money or credits that ran out are a spent allowance too; limitScope then puts them on the account.
  if (/\b429\b|quota|rate.?limit|usage.?limit|too many requests/i.test(error) || spentLimit.test(error))
    return "rate_limit";
  if (/\b5\d\d\b|internal server error|service unavailable/i.test(error))
    return "server_error";
  if (
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|socket hang up/i.test(error)
  )
    return "connection";
  return undefined;
}

/** An allowance that is used up, as against a throttle that lifts in seconds. */
const spentLimit =
  /quota|usage[ _-]?limit|allowance|out of (budget|credits?)|insufficient[ _-]?(quota|credits?|balance)|credit balance|billing|\b(hourly|daily|weekly|monthly|session|\d+[- ]hours?)\s+limit\b|limit (reached|exhausted)/i;
/** The limit names a model or a family of models: other models of the account may still answer. A /model hint names none. */
const oneModel = /(?<!\/)\bmodels?\b|\bpremium\b|\b(opus|sonnet|haiku|fable|mythos)\b/i;
/** Only the whole account can have run out: money, credits, the account or organization itself, a shared session window. */
const wholeAccount = /insufficient[ _-]?(quota|credits?|balance)|credit balance|billing|out of (budget|credits?)|available balance|\bsession\s+limit\b|\baccount\b|\borgani[sz]ation\b|\bworkspace\b/i;

/** Whom a spent usage limit binds: one model, the whole account, or that cannot be told. Undefined when no limit is spent. */
export function limitScope(error: string, model?: ModelRef): "model" | "account" | "unclear" | undefined {
  if (!spentLimit.test(error)) return undefined;
  if (oneModel.test(error) || (model !== undefined && error.toLowerCase().includes(model.id.toLowerCase()))) return "model";
  return wholeAccount.test(error) ? "account" : "unclear";
}

/** True when no other model of the same provider can answer either: its login is refused or missing, or its account has spent its allowance. */
export function signedOut(error: string, model: ModelRef): boolean {
  if (notServed.test(error) || loginFailure(error) === "temporary") return false;
  if (loginRefused.test(error) || loginMissing.test(error)) return true;
  if (limitScope(error, model) === "account") return true;
  // A provider also answers so for one model that this account may not use.
  if (/\bmodels?\b/i.test(error) || error.toLowerCase().includes(model.id.toLowerCase())) return false;
  return (
    loginWanted.test(error) ||
    (/\b403\b|forbidden/i.test(error) && /account|credential|token|api[ _-]?key|organization|subscription/i.test(error))
  );
}

/** One try of a model; `resets` is the provider's word for when its limit lifts. */
type Outcome = Pick<TaskOutcome, "state" | "text" | "error" | "requested" | "answered" | "fallback"> & {
  attempts: TaskAttempt[];
  /** Every model of the chain was tried or passed over, each for a reason that moves the request on. */
  kind?: "model_chain_exhausted";
};

const resetsAt = /\bresets?\s+(?:(?:at|in)\s+)?([^.\n;]+)/i;

/** What to change when no model of a chain could answer. */
export function chainAdvice(category: string | undefined, chain: readonly ModelRef[], available: readonly ModelRef[]): string {
  const missing = [...new Set(chain.map(({ provider }) => provider))].filter((provider) => !available.some((model) => model.provider === provider));
  const where = category === undefined ? "the model chain" : `models.categories.${category}`;
  return [
    missing.length > 0 ? `Not connected in this session: ${missing.join(", ")}.` : "",
    `Fix: point ${where} at models this session has (/models lists the chains), sign in to the provider, or run nmr models sync to refresh the list of models.`,
  ]
    .filter(Boolean)
    .join(" ");
}
type Answer = Pick<ChildResult, "state" | "text" | "error" | "model"> & { untouched?: boolean };

export async function fallback(
  chain: readonly ModelRef[],
  available: readonly ModelRef[],
  attempt: (model: ModelRef | undefined) => Promise<Answer>,
  strict = false,
  category?: string,
): Promise<Outcome> {
  const requested = chain[0];
  const attempts: TaskAttempt[] = [];
  /** Providers no model of which is asked again, with what is written for those passed over. */
  const closed = new Map<string, TaskAttempt>();
  /** Providers one model of which has spent a limit already. */
  const limited = new Set<string>();
  for (const model of chain.length === 0 ? [undefined] : chain) {
    const shut = model === undefined ? undefined : closed.get(model.provider);
    if (model !== undefined && shut) {
      attempts.push({ ...shut, model });
      continue;
    }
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
      result.state === "failed"
        ? blockReason(result.error ?? "", result.untouched)
        : undefined;
    if (model !== undefined) {
      const error = result.error ?? "";
      const resets = reason === undefined ? undefined : resetsAt.exec(error)?.[1]?.trim();
      const limit = reason === "rate_limit" ? limitScope(error, model) : undefined;
      attempts.push({ model, reason, error: result.error, ...(resets ? { resets } : {}), ...(limit ? { limit } : {}) });
      // An unclear limit gets one more model of its provider; when that one is spent too, so is the account.
      if (limit === "account" || (limit === "unclear" && limited.has(model.provider)))
        closed.set(model.provider, { model, reason, limit: "account", error: `Not tried: the account at ${model.provider} has spent its usage limit.`, ...(resets ? { resets } : {}) });
      else if (reason !== undefined && signedOut(error, model))
        closed.set(model.provider, { model, reason: "auth", error: `Not tried: the login of ${model.provider} was refused or is missing.` });
      if (limit) limited.add(model.provider);
    }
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
    error: [
      ...attempts.map((item) => `${item.model.provider}/${item.model.id}: ${item.reason}: ${item.error}`),
      chainAdvice(category, chain, available),
    ].join("\n"),
    requested,
    answered: undefined,
    fallback: false,
    attempts,
    kind: "model_chain_exhausted",
  };
}
