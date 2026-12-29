# Speed, access, search engines: 100, without giving anything up

The goal is 100 in all four categories of Lighthouse, on phone and desktop, with every motion and every picture still there.

## 1. Measure properly

```bash
<build for production and start it>          # never the development server
node <this skill>/scripts/lighthouse.mjs http://localhost:3000/ http://localhost:3000/prices --out .numaru/frontend-design/lighthouse
```

- Three runs per page and device (`--runs 5` when the numbers jump); the middle one counts. `spread` shows all.
- `losses` names what costs points, dearest first. The whole report lies at `report`: read `audits` there, not the pretty page.
- It uses the installed Chrome. `headlessShell: true` in the answer means it only found a cut-down browser: say so, those numbers are not what users get.
- Lighthouse is not part of numaru. The script takes the project's own; otherwise it stops and `--install` loads it into `~/.numaru/lighthouse` (about 100 MB). Tell the user when you do that.
- `--threshold 95`, `--mobile-only` and `--desktop-only` are for trying things out, not for the result.
- Pages behind a login need Lighthouse in the project's own browser tests.
- When it is published, measure the public address again. Network, certificates and delivery are only there.

99 is not 100. If you cannot reach it, say which audit, why, and what it would take.

## 2. Repair the cause

Trace every loss to a line or a build setting.

| Loss | Usual cause |
|---|---|
| late first picture | largest image too big or found late: AVIF or WebP in the right sizes, `fetchpriority="high"`, preload, never `loading="lazy"` on it |
| jumping | images, videos and frames without `width` and `height`; typefaces that replace each other |
| blocked start | styles and scripts in the head: split by route, defer, only the first view's styles inline |
| slow answers to input | long tasks: split, `requestIdleCallback`, a worker |
| too much script | parts that need no script are sent as such: server components, islands |
| typefaces | `font-display: swap`, one preloaded, only the needed letters |
| foreign scripts | after the first action, or through your own address |
| long pages | `content-visibility: auto` with `contain-intrinsic-size` |
| access | real buttons, links and regions; names for fields and symbols; `alt`; contrast; focus; order |
| search engines | title and description per page, `lang`, canonical address, preview data |

## 3. What does not count as a repair

Each of these buys points with quality: removing a motion or a hover; a grey box instead of the picture; hiding content from the check; switching off scripts for the test; reporting the best of several runs. Take the harder way: lighter motion on `transform`, smaller files, later loading.

## 4. Compare with `DESIGN.md`

Points do not see this, so search the code:

- colors in hex or `rgb()` that the file does not name
- sizes of type outside the scale; distances that are no step
- shadows where depth is made by lines, lines where it is made by tones
- colored lines, outlines, advertising, emoji and empty badges: `node <this skill>/scripts/draft-guard.mjs <source folder>`. It reads styles, pages, components, utility classes and CSS in scripts, and ends with 0 when there is nothing
- parts used twice that section 5 does not know

A hundred points with fourteen stray colors is not done.

## 5. Access, as a table

`node <visual-qa>/scripts/measure.mjs <address>` measures contrast, headings, widths and the boxes of the states; the rest you try on the running page (WCAG 2.2, level AA). Hand the table over: point, PASS, FAIL or N/A, and how you know. A FAIL is repaired, or stands in section 8 of `DESIGN.md` because the user accepted it.

| Point | Holds when |
|---|---|
| Contrast | text 4.5 to 1, large text, symbols and edges of controls 3 to 1, in both themes, also examples in fields |
| Focus | Tab reaches every control, each shows its ring, no fixed bar hides it completely |
| Targets | 24 by 24 pixels, or so much free room around a smaller one; links inside a sentence are exempt |
| Keyboard | every action works, and one gets out of everything one gets into |
| Narrow and spread | at 320 pixels nothing scrolls sideways except tables, maps and drawings; with line height 1.5, letters 0.12em, words 0.16em and paragraphs 2em apart nothing is cut off |
| Without skill or memory | dragging has another way; signing in needs no puzzle and allows pasting; help stands in the same place; nothing is asked twice |
| Same size in all states | the box of each control, measured at rest, under the pointer, at work and switched off |

## 6. Report

1. Scores before and after, phone and desktop, all four, middle of how many runs, and which browser.
2. Each repair in one line with the audit it cleared.
3. Differences from `DESIGN.md`, found and repaired.
4. Easy points you refused, and why.
5. What `/visual-qa` said.
6. The table of access.
7. What is still open. If something is below 100, say so in the first line.
