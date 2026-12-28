# Frames, overlays, dialogs, devices, people

## Frames and shadow DOM

`snapshot(page)` descends into frames, cross-origin ones as well, and numbers their elements `f1e3`, `f2e7` in the one
tree. Act on them from the page: `byRef(page, "f1e3")`. A frame listed without children was not entered; name it in your
notes and reach it through `page.frameLocator(selector)`. Shadow roots appear in the tree like any other content.

## Something invisible on top

When a clearly visible element ignores two clicks in a row, suspect a layer above it: cookie banner, modal backdrop,
sticky header, a transparent full-screen element.

`layers(page)` checks 25 points (a 5 x 5 grid inside the viewport), walks from each hit up to a positioned ancestor that
covers at least half the screen, and reports as `blocking`:

- a `dialog`, `alertdialog` or `aria-modal` element that covers 60 percent or more, or
- a `fixed` or `absolute` layer covering 60 percent or more that receives pointer events and is not the page's main
  content.

`snapshotWithLayers(page)` puts the result first: `@layers blocking=<role> "<name>" coverage=..% hint=<selector>` or
`@layers none`. Named: close that layer and continue. None: the overlay theory is wrong, go up the ladder.

## Dialogs

`launch({ dialog })` decides `alert`, `confirm`, `prompt` and `beforeunload` before they can stall the page. Default
`{ accept: true }`; a function receives `{ type, message }` and returns `{ accept, promptText }`. You can still listen to
`page.on("dialog")` for notes. An unanswered dialog makes a script hang with no visible reason, which costs the most time
to find. In ego lite the dialog comes back in the action's receipt; answer with `acceptDialog()` or `dismissDialog()`
before anything else on that page.

## Devices

`emulate(page, "iphone-14")` changes size, density, user agent and touch together. Changing only the size shows the
desktop layout squeezed, which tests nothing. `emulate(page, null)` restores the browser. Afterwards check
`viewport(page)` and redo any coordinates. `launch({ device })` applies a device from the very first request.

## A person takes over

Login, one-time code or a challenge you could not solve: a person is the next step, not a defeat.

```js
const owned = await launch({ headless: false });
// ...
const { outcome } = await requestHuman(owned.page, {
  prompt: "Sign in here, then press Done.",
  until: { url: /\/dashboard/ },          // or { selector }, or async (page) => boolean
  timeoutMs: 300_000,
});
```

The window comes to the front with a dark bar, your prompt and a Done button. Every 500 ms it checks the condition and
the button, until `timeoutMs`. Start such a script with `bg_run` and tell the user what to do in the meantime.

| `outcome` | Meaning | Next |
|---|---|---|
| `continued` | condition met or Done pressed (`reason` says which) | read the page again and go on |
| `timed_out` | nobody finished in time | stop; report which step failed and what you saw |
| `cancelled` | your signal aborted it | stop |

A refusal or a timeout is final. Finding a way around the person is never acceptable.
