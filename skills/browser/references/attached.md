# The attached engine: the user's ego lite

The attached engine is the browser the user is signed into. In numaru that is ego lite. Two ways reach it, and both work
in a task space of numaru's own beside the user's tabs:

| Way | When |
|---|---|
| The `browser` tool | Open, read, click, type, press a key, take a picture. It asks the user before anything that cannot be undone and refuses private addresses unless the user allows them. Use it first. |
| `ego-browser nodejs` from `bash` | Only for what the tool lacks: the user's own tabs, waiting on a condition, select boxes, hover, files, popups, dialogs, frames by subtree, handing control to the user. Read the guide first: `ego-browser skill`, and again after a compaction. |

## The browser tool

| Op | Arguments | Gives |
|---|---|---|
| `status` | | whether a browser runs, and its engine (`ego` is attached, `playwright` is numaru's own empty profile) |
| `open` | `url` (http, https, file, data) | the page loads in numaru's task space |
| `snapshot` | | title, address, text and the elements with refs `e1`, `e2` ... |
| `click` / `type` / `press` | `ref`, plus `text` or `key` | the action; the snapshot is used up afterwards |
| `screenshot` | `fullPage` | a PNG in `.numaru/screenshots/` and the picture itself |
| `close` | | ends the task space; numaru keeps no tabs |

## ego-browser rounds

One round is one script: `ego-browser nodejs <<'EOF' ... EOF`. Variables die with the round; the task space and its page
labels (`p1`, `p2`) live on. Start every later round with `const task = await useTaskSpace("<name>")`.

```js
const task = await createTaskSpace("<task>");           // first round only; one goal, one space
const page = task.page("p1");
await page.goto("https://example.com/");               // waits for load
console.log(await page.snapshot());                    // refs like @21 for this round
```

Targets: `@21` (a ref of the last snapshot), `loc=role:button[name='Send']`, `text=...`, CSS, `xpath=...`. A ref is for
the action you take now; to find an element again later, write a `loc=` from its role and name.

| Need | Call |
|---|---|
| Read | `page.snapshot()`, `page.snapshot({ scope: "full_page" })`, a frame: `page.snapshot({ scope: "subtree", root: "@12" })` |
| Exact markup or values | `page.evaluate(fn, arg)`, return plain JSON with only the fields you need, never the whole `innerText` or HTML |
| Click, fill, hover, select | `click`, `fill`, `hover`, `selectOption(target, { label })` (by value, label or index) |
| Keys | `page.press(target, "Enter")`, `page.keyboard.press("ControlOrMeta+A")` |
| Wait | `waitForURL`, `waitForSelector(..., { state: "hidden" })`, `waitForFunction`; never a fixed sleep |
| Pixels | `page.screenshot({ path })`, then `page.mouse.click(x, y, { label })` in CSS pixels |
| Popups, dialogs | start `page.waitForEvent("popup")` before the click; `acceptDialog()` / `dismissDialog()` |
| Files | `setInputFiles`, `waitForFileChooser`, `waitForEvent("download")` then `saveAs` in the same round |
| Requests with the page's cookies | `page.fetch(url, options)` |

Traps:

- A menu a click opens can be closed by the same click. Focus it and press Enter instead.
- Controls that appear on hover are "not visible" until you hover the trigger and read again.
- A selector must match exactly one element; one at the top beats one in a frame. Use subtree refs for frames.
- The page's console is hidden from CDP on purpose, so sites cannot see automation. Leave it so unless debugging needs it.

## The user's tabs

`await task.tabs()` lists every tab with `openedBy`. A page marked `(user)` belongs to the user: you may read and operate
it, never close it. To enter a space that belongs to the user or has ended, claim it only when the user asked
(`listTaskSpaces()`, then `claimTaskSpace(name)`). Never guess an id, and never repeat a claim the user refused.

## When a person must act

Login without credentials from the user, one-time code, payment confirmation, consent: call
`await task.handOff()`, end the round and tell the user exactly what to do. When they say it is done:
`const task = await takeOverTaskSpace("<name>"); const page = task.userPage();` and read again. A space in
`user_control` waits; if the user took over or stopped, stop and do not start another space this turn.

A CAPTCHA is not on that list: solve it yourself first, with the coordinate methods of
[ladder.md](ladder.md) (checkbox click, tiles read through `page.screenshot()`, slider drag with `page.mouse`).
Before handing off, reload once, and read a mailed code when the site sent one. Hand off only after two different
methods failed.

## Finishing

Every finished goal ends with `await task.finish({ keep: [] })` in its own round, before you report. Keep a page only when
the user asked or must continue there. The `browser` tool does the same with `op: close` and at the end of the session.

## Refusals and errors

| What you see | Do |
|---|---|
| "Stale element ref" | take a new snapshot; refs of an older one point elsewhere |
| "Action refused" (the tool asked and the user said no) | stop that action; do not try it another way |
| ego names the space `user_control` | wait for the user; do not take over on your own |
| a page the browser will not attach (settings pages, DevTools open) | say which page and why |
| a timeout | read the page state before one retry |
| `EGO_TASK_SPACE_NAME_IN_USE` | if it is your earlier space for this goal, claim it; else follow the message |
