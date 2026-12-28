# Following a site

"Like this address", "rebuild this page". A running page can be measured; do not guess from a screenshot.

You take the **system**: values, order, parts, states, motion. The user's own content goes in. Logos, names, texts and pictures of others stay there, unless the site is the user's.

## 1. Measure

`node <this skill>/scripts/extract.mjs --url <address> --out .numaru/frontend-design/site`

It opens the page at 390 (as a phone), 1440 and 1920 and writes `extract.json` and `model-<width>.png`. It reads what the browser computed, not the style files: those are shortened, split or made by scripts. In the file:

| Field | Use |
|---|---|
| `values` | text colors, type, backgrounds, corners, shadows, distances, transitions with the number of uses: the frequent ones are the system, the single ones are exceptions |
| `variables`, `breakpoints`, `keyframes`, `fonts` | names and motion the site itself uses |
| `areas` | the large areas with place, size, grid columns, and which one scrolls |
| `files` | pictures, videos, backgrounds |
| `states` | for one control of each look: at rest, and what changes on hover, press and focus |

`closedSheets` counts style files that the browser does not let scripts read. Their computed values are there all the same; only names and keyframes may be missing.

- More controls: `--state '<selector>'`, several times. Dark theme: a second run with `--theme dark`.
- What only appears after a click (menus, windows, tabs, loading, failures): open it with the `browser` tool and look.
- Behind a login: the `browser` tool, with the user. This script has an empty profile.
- If the site refuses automated visits, do not get round it. Ask for pictures.

Look at all three pictures yourself, and scroll the page once in the `browser` tool. What moves while scrolling is not in the numbers.

## 2. Write it down

Turn it into `DESIGN.md` (`design-system.md`). Round clusters to a scale: 15.8, 16 and 16.2 are one step. For each value note where it was seen. Write what changes between the widths. What is not in `DESIGN.md` does not appear in code.

## 3. Build

One part at a time: build, look, compare with that place in the model, correct, next. Real elements everywhere, no picture where a control belongs. If the site is the user's own, use its real files instead of stand-ins.

## 4. Compare

`/visual-qa` with all four reviewers, against `model-*.png`: every page, every width, hover, focus, press, and the motion itself, not only its end.

Mistakes one sees often: only the state at rest was built; only the desktop was compared; the page matches but nothing in it can be used twice.
