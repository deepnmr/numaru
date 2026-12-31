# Escalating when actions fail

Count failures per target. After the **second identical miss**, change the method by moving up one row of this table;
a third attempt with the same method is a bug in your approach. What went wrong tells you the row; no need to ask.

| Row | Method | Move up when |
|---|---|---|
| 1 | `snapshot(page)`, then `byRef(page, ref)` | no ref for it, the ref went stale, something covers it, or clicks hit a neighbour twice |
| 1b | `snapshotWithLayers(page)` / `layers(page)` | the overlay check says `@layers none`, or the overlay is gone and clicks still miss |
| 2 | `pointer(page)`: work in viewport pixels | canvas, home-made controls, drag areas, extension popups; move on when clicks miss or picture and positions disagree |
| 3 | `emulate(page, "desktop-1440")`, check `viewport(page)`, then row 2 again | positions drift after a resize, a density change or in a tab you did not open; move on when clicks land but input is ignored |
| 4 | the challenge methods below | a challenge is the obstacle; move on when it clears but the flow still stops |
| 5 | the browser's log: `owned.log()`, or the text `close()` returns | the log points outside the page |

Row 5 produces a written finding, not a code change on a hunch: a missing permission, a crashed extension worker or an
unavailable authenticator cannot be fixed in the script.

In ego lite the rows exist too, with its calls: refs of `page.snapshot()`, pixels through `page.screenshot()` and
`page.mouse`. A challenge is attempted there just as in an owned browser; `task.handOff()` comes only after two
different methods failed.

## Coordinates only on a fixed screen

`pointer()` uses viewport pixels. If the drawing and the coordinate system disagree, every click is off by the same
amount and retrying repeats the miss exactly. So first fix the screen (`emulate` sets size, density and touch at once),
ask the page what it sees (`viewport(page)`), and only then take a fresh picture to read positions from. Positions taken
from any earlier picture do not count. This holds for every page you touch, tabs you did not open included.

## About refs

- Each snapshot issues new refs and invalidates the old ones. Use refs from the newest snapshot only, never keep them
  across snapshots and never turn them into CSS.
- A ref inside a frame (`f1e3`) is still resolved from the page with `byRef(page, "f1e3")`; there is no need to fetch the
  frame first.
- Snapshots are compact text already. `tokens(text)` estimates their size before you pass one on.

## Challenge widgets

Treat a challenge as one more step of the flow: solve it, prove it is gone, carry on.

| Widget | Method |
|---|---|
| a checkbox inside a nested frame | take its box from `snapshot(page, { boxes: true })`, then `pointer(page).click(box)` |
| slider or puzzle piece | `pointer(page).drag(from, to, { steps: 25 })`; if refused, add steps before moving the end points |
| distorted text or digits | `pointer(page).region(box, path)`, open the picture with `read`, type what you read |
| grid of pictures | one picture, decide which cells, `pointer(page).click(cell)` for each |

A box measured before the screen was fixed is shifted by a constant: after misplaced clicks, do row 3 and measure again.

Proof is a new snapshot without the challenge. If none of the methods works on a page an ordinary browser opens, the
browser is the problem: start over with `launch({ cloak: { profileDir } })`.

## When to hand it to a helper

Pixel work loops: picture, decide, act, check. If that loop would eat your context, give the page, your script and these
references to a single `task` helper and ask for the state after the solution. Keep it yourself when it is short or you
already hold all the state.
