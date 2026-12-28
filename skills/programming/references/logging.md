# Logging

A log line has two honest readers: the operator piecing an incident together, and the developer trying to reproduce a bug. A line that helps neither is pure cost. It takes storage, adds noise, and pulls attention away from the lines that matter. Every rule below follows from that.

This file does not pick a logging library. Stack defaults live in the canonical library table of `references/stack.md`, and whatever the project already does beats both (rule 0).

---

## Rule 0: learn how the project logs before you add a line

**Before you emit anything, find the project's practice.** Search for where the logger is initialized, for a wrapper module, for log calls in neighboring files, and read the agent docs (AGENTS.md, CLAUDE.md).

| You find | You must |
|---|---|
| A designated logger or wrapper | Use exactly that: its levels, its field names, its way of passing errors. Copy the shape of the closest well-written call, not your own habit. |
| A library you would prefer | Ignore your preference. NEVER add a second logging framework next to an existing one. |
| Plain `console.*` or `print` | Keep it for output the CLI user sees. For diagnostics, suggest structured logging in your reply; do not convert the project on your own. |
| **No logging at all** (a library, a small CLI, a script) | **Leave it that way.** A library that starts logging has changed behavior its users never asked for, and a 40-line script needs no framework. If logs would really help, say so in your reply. Add them only when the user asks or the task is about observability. |

Going around the designated logger with a bare `console.log` or `print` "just for one line" is the logging version of `as any`. It skips every contract the project built: stage routing, formatting, redaction, shipping.

Serialization contracts are project knowledge: reserved field names, argument order, the key under which an Error must be passed. Learn them from the logger config and from existing calls. If the agent docs do not mention the contract, write down what you learned there as part of your change.

## New service: when you own the setup

A new service gets this much logging infrastructure and nothing more:

1. **A single init module.** Call sites import a logger that is ready to use. Only the init module knows the stage; no call site reads `NODE_ENV` or similar to choose how to log.
2. **Output split by stage.** In dev, human-friendly output (pretty, with colors). In prod, structured output a machine can parse (JSON on stdout). The logger API is identical in both; the stage swaps sink and format, never the call sites.
3. **A threshold per stage.** `debug` in dev, `info` in prod, overridable through an env var such as `LOG_LEVEL`.
4. **The standard structured logger of the stack** (named in `references/stack.md`). Never write your own.
5. **Prove error serialization.** Before you rely on error logs, push one real Error or exception through the PROD formatter and assert that type, message and stack survive. Each structured logger has a contract for reserved keys. Break it and you usually get an empty `{}` where the stack trace belonged, and you find out mid-incident. The test is one line; write it during setup and this class of bug is gone for good.

## Picking a level: by consumer, not by gut feeling

**The level decides where a line goes. Pick it by naming who reads the line and what they will do. If you cannot name a reader, do not log the line.**

| Level | Who reads it and what they do | Use it when |
|---|---|---|
| `error` | Alerting pages a person right now | **The service failed** at an operation the user sees, and it cannot recover by itself. |
| `warn` | Looked at in batches: dashboards, weekly triage | The request WORKED, but by an unusual route: a retry, a fallback, degraded mode, suspicious data. |
| `info` | Read during an incident to rebuild the timeline | A state change the story of the request needs: a session, job or connection was created, finished or destroyed. |
| `debug` | The developer reproducing locally | Fine-grained tracing. **Never present in prod.** |

Two consequences people break all the time:

- **`error` is for failures of the service, not of the request.** A 4xx is a client mistake that the service handled correctly. Log it at `warn` at most, or `info` for routine misses. Keep `error` for 5xx-type outcomes, where the service could not do its job. If 4xx goes to `error`, every crawler poking at `/wp-admin` floods the alert channel, and a flooded channel is as good as none.
- **A failure at `info` goes unseen.** A message that says "failed" is `warn` or `error`, never `info`.

## Placement: log what is decided, not what is done

Put log lines where the system makes a decision, not where it does work:

- **Boundaries:** a request arrives or a response leaves; calls to external systems and their failures.
- **State changes:** sessions, jobs and connections being created, completed or destroyed.
- **Decisions:** a retry was chosen, a fallback kicked in, the cache was skipped, degraded mode began.
- **The single place where an error is finally handled.**

Pure functions, utilities and private helpers never log. Callers that have context log outcomes; the internals stay quiet. Concretely:

- **One event, one line.** Logging and rethrowing at each layer makes one incident look like five similar ones. Log where the error is handled; layers that only pass it on say nothing.
- **Replying to the caller is not logging.** Turning a failure into a response satisfies the caller and leaves operations in the dark. That covers an HTTP 5xx body, an SSE error event, an error string handed back to an LLM as a tool result, and a non-zero exit code. Audits of error paths find this more than anything else: the caller got an answer and on-call got nothing. Any path that turns a failure into a signal for the caller logs it exactly once, in the layer that handles it. When several conversion layers are stacked, flag the error as logged in the handling layer (a symbol or flag on the error object) so that outer catch-all handlers skip it. One incident, one line.
- **Expected feedback to the caller is not an event.** Validation results sent back as a normal response are response content, not anomalies. That includes tool output an LLM agent reads ("string not found", lint findings, a notice about a sandbox boundary). Log only the real I/O and subprocess failures behind such results, and security rejections.
- **Mechanical logging belongs in middleware.** Wire request and response logging once in the framework layer; never build it by hand in each handler. Exclude busy paths with no signal (health probes, metrics scrapes) there, as data in an exclusion set, not as `if` statements spread around.

**No logs "just in case".** "We might need it" is not a reader. A line earns its place with evidence: a debugging session that wasted rounds because some state was invisible (see the last section), an incident postmortem, an alert that needs the field.

## What a line must look like

- **Constant message, data in fields.** The message is a fixed string you can grep: `logger.warn({ invoiceId, attempt }, "invoice resend")`, never `` `resending invoice ${invoiceId}` ``. A message with values baked in cannot be counted, grouped or alerted on.
- **Correlate every line.** Lines scoped to a request carry the trace or request id; lines about an entity carry its id. A line you cannot join to its request is noise at exactly the moment logs matter.
- **Name events by meaning** (`invoice.void`, `checkout.fallback`), not by position ("Step 3"). Step numbers tie the log to today's call order, and the first refactor makes them wrong.
- **No secrets.** Tokens, credentials, session cookies and personal data never go into a log line. Clean URLs before you log them by stripping or masking query parameters such as `token` or `key`. A leaked log is a leaked credential.
- **Payloads go to tracing, not to logs.** In LLM and agent systems, user messages, model replies and tool output belong to the tracing product (turn recorder, trace exporter). A log line holds a hash, a length and at most a short excerpt for correlation. Dumping conversations into logs bloats storage and exposes data the log pipeline was never secured for.
- **Logging must not crash the program.** If a log call can fail (serializing odd state, a wrapper that does I/O), catch that failure, report it as a `warn` through a path that cannot fail, and let the operation go on. An empty catch around a log call is still an empty catch.

## Anti-patterns

| Pattern | What goes wrong |
|---|---|
| `console.*` or `print` instead of the designated logger | Skips stage routing, redaction and shipping; nobody sees it in prod |
| Adding a logging framework where the project had none | An unrequested behavior change; breaks rule 0 |
| 4xx logged at `error` | Noise hides the real pages |
| Logging and rethrowing at every layer | One incident looks like five |
| A failure turned into a caller response (5xx body, SSE error, tool-error string for an LLM, exit code) without a log | The caller got an answer; operations got nothing |
| Logging expected validation feedback that goes back to the caller | It is response content, not an event, and it buries real failures |
| Values interpolated into the message | Cannot be aggregated or alerted on |
| "We might need it" logs | No reader, so pure cost |
| Debug prints left in as permanent `info` | Narration instead of state changes |
| Trusting error serialization without the proof test | `error: {}` in prod, found during the incident |

## From debugging to logging

Sometimes a session with the `debugging` skill needs extra rounds *because state could not be seen*: nothing showed which branch ran, what a value was, or whether the fallback fired. That blind spot is a defect next to the bug. **The fix ships together with the log line that would have made the diagnosis take one round.** Put it at a decision point, level it by its reader, use fields instead of interpolation, and send it through the project's designated logger.

The reverse holds too. Every temporary `print`, `dbg!` or `console.log` added *while* diagnosing is a debug artifact and gets removed during cleanup. To sort the two, apply the reader test: a line with a reader you can name going forward is part of the fix; a line that only helped today's session is an artifact.
