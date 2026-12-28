# Another model answered: `Model fallback: a/b -> c/d (reason)`

Two different mechanisms change the model. Find out which one the user met.

## The main session (the engine switches, numaru tells)

The engine (mitdol) retries the main session with the next model of `fallbackModels` in
`~/.numaru/agent/engine.json` when the provider fails. numaru fills that list from its own setting
`models.mainFallback`: `nmr models apply` writes it (`src/models/apply.ts`, the file stays private, mode 600)
and refuses an entry that is not `provider/id`. `/models` shows the list.

When the engine sends `model_fallback` (from, to, reason), `src/models/index.ts` shows the warning
`Model fallback: <from> -> <to> (<reason>)` and appends a `numaru:model-fallback` entry to the session, so the
switch can still be seen in the record after the screen is gone. The reason is the engine's class of the
error, for example `server_error` for a 503. How many times the engine retries before it switches is decided in
the engine; read its `dist/` when the user asks about that.

## Helpers (numaru switches)

A `task` helper runs with the models of its category (`models.categories.<category>`, else `default`; empty
means the session's model). `src/models/fallback.ts` goes through that chain:

1. A model that is not connected in this session is skipped without a call and noted as `unavailable`.
2. The helper runs. Its error text is masked for secrets and cut at 1024 characters.
3. Only four kinds of failure move on to the next model (`blockReason`): `auth` (401, 403, bad key),
   `rate_limit` (429, quota, usage limit), `server_error` (5xx), `connection` (refused, not found, timed out,
   fetch failed). Abort, cancel, a full context and tool errors are excluded first: they would fail on any model.
4. Success, or a failure of another kind, ends the chain. The result says which model was asked for, which one
   answered, whether that was a fallback, and every attempt with its reason.
5. With `models.strictModel` an answer from another model than the one asked for counts as failed.

## Worth telling

The switch is never silent: the main session gets a warning and a lasting record, and every helper result
carries the requested and the answering model and the attempts. Errors that another model cannot fix do not
burn through the chain, and the failure text is masked before it is stored anywhere.
