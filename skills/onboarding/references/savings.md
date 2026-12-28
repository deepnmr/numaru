# The savings estimate, rule by rule

`node <this skill>/scripts/savings.mjs [<file or folder>...] [--prices <api.json>] [--offline]`

Without paths it reads every `*.jsonl` below `agent/sessions/` of `~/.numaru`, `~/.mitdol`, `~/.kbsi`, `~/.omo`,
`~/.senpi`, `~/.pi`, `~/.omp` and `~/.gjc`: the logs of the pi format (version 3), which numaru writes too. Logs of
other products do not count toward tokens; use them for counts, lengths and patterns only.

The rules the script follows, so that you can explain any number it gives:

1. **Prices.** It loads `https://models.dev/api.json` (20 seconds at most). The top level maps providers; each has
   `models`, and each model's `cost` gives `input`, `output`, `cache_read` and `cache_write` in US dollars per
   million tokens. Without the catalog (`--offline`, or the request fails) every session counts as
   insufficient data; `pricing` then says `unavailable`. `--prices` reads a saved copy instead.
2. **Order.** Files by file name (the names begin with the time), then lines in file order. A line whose
   `timestamp` does not parse is skipped, a `model_change` too (`skippedLines.malformedTimestamp`). Lines that
   are not JSON are skipped as `unreadable`.
3. **Usage.** Only `message.usage`, with `input`, `cacheRead`, `cacheWrite` and `output` as they are. The three
   input kinds do not overlap: all input is `input + cacheRead + cacheWrite`. A session whose input is zero
   is left out (`sessions.zeroInput`).
4. **Which model.** The message's own `provider` and `model` when it names both; else the latest
   `model_change` (`provider`, `modelId`); before the first one, the first `model_change` of the file. With
   none at all, the entry is left out.
5. **Which price.** First the exact provider and model. Else the first provider in alphabetical order whose
   models (also in order) hold that model id; `pricedAs` shows which. When any entry of a session lacks one of
   the four prices, the whole session is insufficient data (`sessions.insufficient`).
6. **Sums.** Per provider and model (`byModel`), then over everything. Cache rate =
   `cacheRead / (input + cacheRead + cacheWrite) * 100`.
7. **Money.** Actual cost = `(input * price.input + output * price.output + cacheRead * price.cache_read +
   cacheWrite * price.cache_write) / 1_000_000`. Saved by the cache = `cacheRead * (price.input -
   price.cache_read) / 1_000_000`. `baselineCost` is what the same work would have cost without it.
8. **Rounding** only at the very end, to cents (`Math.round(value * 100) / 100`), never per message, model or
   session. The result carries `estimate: true`; say "estimate" when you show it.

## Showing it

One line of method in their language, the numbers, then stop. Name the cache rate, the actual cost, the cost
without the cache and the saving, and the model that saved most. Mention insufficient sessions only as a count.
