# The owned engine

A Chromium your own script starts and owns, with a profile of its own: nobody's logins, full control. You write a short
`.mjs` file, import `DIR/scripts/owned.mjs` by its absolute path, and run it with `node` through `bash` (or `bg_run` when it
waits for a person). Keep the script under `.numaru/ulw/browser/<slug>/` with its output.

```js
import { launch, snapshot, byRef } from "/abs/path/skills/browser/scripts/owned.mjs";
const owned = await launch({ headless: true });                 // a fresh profile folder, removed by close()
try {
  await owned.page.goto("https://example.com/");
  console.log(await snapshot(owned.page));                     // refs e3, f1e3 (inside a frame)
  await byRef(owned.page, "e3").click();                       // a ref straight from the latest snapshot
  await owned.page.screenshot({ path: "shot.png" });
} finally {
  console.error(await owned.close());                          // success and failure; prints the end of the browser log
}
```

Variables die with the process. Do the read and the actions that depend on it in the same run, and print what the next
run needs.

`launch()` options:

| Option | Meaning |
|---|---|
| `headless` | default `true`; `false` for a person to see the window |
| `profile`, `keepProfile` | a folder of your own and whether to keep it. Without `profile` the folder is temporary and removed. A kept profile is a signed-in browser nobody watches: remove it when the task ends |
| `device` | `iphone-14`, `pixel-7`, `ipad-air`, `desktop-1440`: size, density, touch and user agent together |
| `dialog` | default `{ accept: true }`; or a function of `{ type, message }` returning `{ accept, promptText }` |
| `cloak` | `{ profileDir, seed }`: CloakBrowser on a pinned identity (below) |
| `executablePath`, `args` | another Chromium, more switches |

`owned.page` and `owned.context` are playwright objects: `goto`, `click`, `fill`, `press`, `hover`, `check`,
`selectOption`, `dragTo`, `setInputFiles`, `screenshot`, `pdf`, `evaluate`, `waitForURL`, `keyboard`, `mouse`,
`frameLocator`, `waitForResponse`, `emulateMedia`. Wait on a condition, never on a clock:

| Wait for | Call |
|---|---|
| an element, or that it is gone | `locator.waitFor({ state: "visible" })`, `"hidden"` |
| an address | `page.waitForURL(pattern)` |
| the answer to a click | `const answer = page.waitForResponse(match)` **before** the click, `await answer` after it |
| anything the page can say | `page.waitForFunction(fn, undefined, { timeout })`: the options are the third argument |
| loading | `page.waitForLoadState("domcontentloaded")`; `networkidle` never comes on pages that poll |

`pointer()` alone pauses, 600 ms after an action by coordinates: a canvas offers no condition to wait for.

## Owned or attached?

Owned fits when the task needs control the user's browser cannot give: a synthetic or throwaway identity, a fingerprint
you choose, coordinates and drags for a challenge widget, listening to and rewriting requests, a recorded trace with HAR
and screenshots (recording a person's real session is not acceptable), or a run nobody watches. As soon as the user's
login matters, attached is the answer. Text from an address that blocks belongs to neither: use `ultimate-browsing`.

## Stealth: CloakBrowser

CloakBrowser is a Chromium with fingerprint patches in its source. `launch({ cloak: { profileDir } })` finds it under
`~/.cloakbrowser` (or `CLOAKBROWSER_BIN`), pins a seed from 10000 to 99999 to the profile on first use (in
`.numaru-cloak.json`, mode 0600) and refuses a different seed or switches that would change the identity later, so a
site sees the same browser every time. `CLOAK_PROFILE_DIR` and `CLOAK_FINGERPRINT_SEED` give the defaults. Do not add an
init script for `navigator.webdriver` or stealth plugins: the engine is patched itself. A stealth binary is not proof of
access: look at the result and report a challenge that remains.

## Helpers in owned.mjs

| Helper | Read |
|---|---|
| `snapshot`, `byRef`, `layers`, `layersLine`, `snapshotWithLayers` | [ladder.md](ladder.md), [frames-and-humans.md](frames-and-humans.md) |
| `pointer`, `emulate`, `viewport`, `DEVICES` | [ladder.md](ladder.md) |
| `snoop`, `collectWhileScrolling`, `trace`, `toHar`, `routes`, `injectCookies`, `sanitizeCookies` | [network.md](network.md) |
| `requestHuman` | [frames-and-humans.md](frames-and-humans.md) |
| `tokens` | bytes and an estimate of tokens of a text, before you send it to a model |

Snapshots are already compact text; send them as they are.
