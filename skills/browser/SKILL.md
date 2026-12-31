---
name: browser
description: "Works in a real browser: ego lite where the user is signed in, or a Chromium you start yourself for scraping, bot-scored sites, network capture and QA traces. Not for plain searches or fetches."
---

# Browser

`DIR` stands for this file's folder as an absolute path.

## Pick the engine first

| The task | Engine | How |
|---|---|---|
| Something behind the user's login, their open tabs, a form, clicking through, a screenshot, testing a site | **attached**: ego lite, the browser the user is signed into | the `browser` tool; `ego-browser nodejs` for what the tool lacks ([references/attached.md](references/attached.md)) |
| A disposable profile, bot detection, a challenge, the requests as data, a QA trace, pixel work, running headless | **owned**: a Chromium started by a script you write | `DIR/scripts/owned.mjs` ([references/owned.md](references/owned.md)) |
| A host that answers with 403 or a WAF page, a platform with its own reader, an archived copy | neither of them | the `ultimate-browsing` skill |

Prefer the attached engine: only it has the user's sessions, and only there can the user step in at once. Do not quietly
switch engines. When the attached one is unavailable, run the doctor, do the
steps that are yours, and pass the user the one that is theirs.

## What the session allows

| You see | Then |
|---|---|
| a `browser` tool whose `status` reports `ego` | work attached, through the tool |
| the tool reports `playwright` | the tool drives numaru's own empty profile: owned, without logins. Tell the user a signed-in task is not possible this way |
| no `browser` tool at all (switched off or denied) | no browser work. Do not get there by `ego-browser` or an owned script; say that browsing is off |

The tool stops and asks the user before clicks that send, post, pay, order, subscribe, delete or close an account, and
before any key except Tab. Inside `ego-browser nodejs` nothing asks for you, so ask first yourself with `ask`, and wait.
"No" ends that action: report it, do not retry, do not look for another route. If the user takes over or stops the
browser, stop as well and start no other browser work in this turn. These checks catch honest mistakes; they are not a
security wall, so do not probe them.

## Check the setup

`node DIR/scripts/doctor.mjs` answers in JSON.

| `state` | Meaning |
|---|---|
| `ready` | ego lite answers; work |
| `no-ego` | ego lite is missing; installing it is the user's step |
| `ego-broken` | installed but silent; open it yourself and run the doctor again, and only if it stays silent ask the user |
| `attached-off` | numaru's setting allows the owned engine only |

`userBrowser` names the browser where the user's logins live and how certain that is; `remedy` is the next step. Before
importing anything, read [references/setup.md](references/setup.md): import from the browser the user really works in,
not from whatever is installed; memory first, a question when the doctor cannot decide, and the answer saved.

A missing attached engine is no reason to start a headless browser: that browser knows none of the user's sessions.

## Working attached

- Open the address, take a `snapshot`, act on a ref from **that** snapshot. Every snapshot hands out new refs.
- After a navigation or a larger change all refs are void; snapshot again.
- `screenshot` when appearance matters or the tree is too thin.
- Two equal failures: change the method ([references/ladder.md](references/ladder.md)). A third equal try is a mistake.
- Finish every time, also after an error: `close` in the tool, `task.finish({ keep: [] })` in ego-browser.
- The user's tabs, waiting for a condition, popups, uploads and hover go through `ego-browser nodejs`, one named task space
  per goal. Tab ids are never guessed; a refused claim is never repeated.

## Only a person can pass

Logins, one-time codes, payment confirmations, consent prompts. ego-browser: `await task.handOff()`, end the
round, tell the user what to do, later `takeOverTaskSpace(name)` and read again. Owned browser:
`requestHuman(page, { prompt, until, timeoutMs: 300_000 })`. A cancel or a timeout stands; never work around it.

A CAPTCHA is yours first, in the owned browser and in ego lite alike: solve it with the methods of
[references/ladder.md](references/ladder.md) (checkbox, picture tiles, slider). Before giving it to the person, reload
the page once and, when the site mailed a code instead, read that code. Only two different failed methods pass it on.

## Never

- Read passwords, tokens, cookies or recovery codes out of a page with `evaluate`. The point of the attached engine is
  that it is signed in already.
- Clear cookies, cache or site data of the user's profile: it logs them out everywhere, and no task here needs it. If the
  user wants it, read the clearing guide of the ego-browser skill first.
- Steal focus: stay in your own task space, out of the user's windows.
- Leave a task space open: one short, named space per goal, finished at the end.
- Use the attached engine on bot-scored or WAF hosts: those go to the owned engine with CloakBrowser
  (`launch({ cloak })`). Only when the session has no browser at all does the answer become "this needs a browser the
  session does not allow".

## References

| Need | File |
|---|---|
| tool operations, ego-browser rounds, targets, traps, tabs, hand-over, errors | [references/attached.md](references/attached.md) |
| doctor, the user's browser, importing logins, a browser on another machine | [references/setup.md](references/setup.md) |
| owned engine: launching, profiles, CloakBrowser, helpers | [references/owned.md](references/owned.md) |
| escalation, coordinates, challenges | [references/ladder.md](references/ladder.md) |
| requests as data, scrolling, traces, interception, cookies | [references/network.md](references/network.md) |
| frames, overlays, dialogs, devices, people | [references/frames-and-humans.md](references/frames-and-humans.md) |
| one value from an unlocked 1Password vault | [references/1password.md](references/1password.md) |
