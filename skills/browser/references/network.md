# Taking data from the network

Pages that show lists, tables or search hits nearly always load them as JSON first. Take that JSON: it is complete, has
types, contains no markup and survives the next redesign. In your own browser, listening is free and invisible to the
site. Scraping the rendered page is what you do when there is no such request.

```js
const watcher = snoop(page, { maxBodyBytes: 512 * 1024 });       // before the step that triggers the request
await page.goto(url);
const hit = await watcher.waitFor({ url: /\/api\/search/, mimeType: "application/json" }, { timeoutMs: 10_000 });
const rows = watcher.popJson();                                  // parsed JSON bodies; empties the buffer
console.log(watcher.summary({ max: 20 }));                       // one line per request seen
watcher.dispose();
```

| Part | Detail |
|---|---|
| match | a function of the entry, or `{ url, method, mimeType, resourceType }` where `url` and `mimeType` are text or RegExp |
| entry | `url`, `method`, `status`, `mimeType`, request and response headers, `body` as text, `size`, `failed` |
| limits | bodies over `maxBodyBytes` are dropped (`bodySkipped`); at most `maxEntries` (500) entries are kept |
| `waitFor` | resolves with a matching entry, also one that arrived already; rejects after `timeoutMs` |

## Conditions, not pauses

A sleep of fixed length is either too short on a slow machine or wasted on a fast one. Attach the listener (`snoop`, or
`page.waitForResponse`) before the click or navigation that causes the request, then wait for that request with a limit.

## Endless lists

```js
const items = [];
for await (const batch of collectWhileScrolling(page, watcher, { minItems: 200, maxScrolls: 10, extract: (json) => json.items }))
  items.push(...batch);
```

Each round scrolls about one screen, collects the JSON that came in and stops at `minItems` or after `maxScrolls`. Always
set both, or a page that never runs out keeps you scrolling forever.

## Evidence of a run

`trace(page, { dir })` wraps steps: `await t.step("submit", () => ...)` stores a screenshot before and after each step,
and meanwhile console lines, page errors, navigations, dialogs and requests. `await t.stop()` (put it in `finally`)
writes `trace.jsonl` and `trace.har`; `toHar(entries)` does the HAR part for any snoop entries. With these files a failure
can be examined later instead of hoping it repeats. Bodies over 1 MB (`maxBodyBytes`) are left out, otherwise media
pages fill the trace with bytes nobody reads.

## Changing requests

`const r = routes(page)` then `await r.add(pattern, handler)`: the pattern is a glob, a RegExp or a function of the
request; the handler calls `route.continue()`, `route.fulfill({ status, body })` or `route.abort()`. Use it to fake an
endpoint, to make one request fail and test the error path, or to drop third-party noise. Interception costs time on
every request and changes timing, which detectors notice: call `await r.dispose()` as soon as you are done, and on
bot-scored sites only listen.

## Cookies

`await injectCookies(owned.context, cookies)` loads an exported cookie list into your profile, after `sanitizeCookies`
dropped expired and repeated entries and forced `__Host-` cookies to secure and path `/`. Navigate or reload afterwards.
It helps with ordinary logins. It does not help where it matters most: services that tie a session to a device reject it
in a new browser, and password managers keep their session in one tab only.

Taking a session out of the user's own browser profile is never done. A task that needs their login uses the attached
engine.
