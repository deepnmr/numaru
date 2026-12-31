# A still figure for a document or a deck

A page in a reply follows the reader's theme and width. A figure in a report, a paper or on a slide does neither: it is a
picture of fixed size that somebody places, prints and projects. This text is for that second case only. The page for a
reply stays as `SKILL.md` describes it, and the two are never mixed: no fixed canvas in a reply, no theme tokens in a figure.

## When, and how many

- A figure earns its place when it shows a comparison, a course over time, a structure or a route that the text beside it
  would need a paragraph for. A single number, a list or a decoration is no figure.
- Count before drawing. A short answer has none. A report of a few pages has at most two; a long one a handful, each
  referred to from the text by its number. Two figures that show the same thing are one too many.
- One statement per figure. Its title says that statement, as in a page for a reply.

## The canvas

- One file, HTML or SVG, with everything inside it. Default `960x640`, drawn at twice that in pixels. For a slide take the
  ratio of the deck (`1280x720`), for a column of a paper its width.
- **Fixed colors are right here**, since paper and projector have no theme: a white ground, near-black text, grays for axes
  and what recedes, and one accent for what the statement is about. A second accent only for a second series.
- Values stand at their marks. A legend is needed only when direct labels do not fit; a grid only when a value is read off it.
- No shadow, gradient, frame or rounded panel around the drawing, and no interaction: hovering and animations do not
  reach a PNG. Draw in markup, so that the picture does not depend on when a script ran.
- The numbers come from a saved query, exactly as in step 1 of `SKILL.md`. The source and the day of the data stand in
  small type at the lower edge of the figure itself, because a picture travels without its document.

## The narrow figure

A figure that also goes into a phone layout or a narrow column gets a second drawing from the same file, not a shrunken
copy. Under a media query (`@media (max-width: 480px)`) it keeps the title, the values that carry the statement and the
source, and drops the rest: secondary labels, grid lines, notes, the legend where direct labels do. Marks may stack or
turn sideways. Text is never set below 12 px there.

## Draw and check

`DIR` is the folder of this skill.

```bash
node DIR/scripts/figure.mjs <figure.html> --out <figure.png> --size 960x640 --scale 2 --narrow 390x520
```

It draws the file on this computer with every request refused, writes `<figure>.png`, `<figure>-narrow.png` and the report as `<figure>.json`, and
names under `problems`: requests, script errors, a drawing larger than its canvas, text that reaches beyond it, text
below 11 px (12 px on the narrow canvas), an empty drawing. `look` is a hint for your eyes. Repair until `problems` is
empty, then `read` both pictures: nothing else tells whether the statement is visible at a glance.

The checks of a reply page do not apply: `preview.mjs` would report every fixed color and the fixed width, and it would
be right for a reply. When it matters that a chart is exact to a tenth, build the marks with the `data-` names of
[page.md](page.md) in a page first, let `preview.mjs` measure them there, and carry the measured geometry over.

## A start

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Loans by branch, 2026</title>
<style>
  html, body { margin: 0; background: #ffffff; color: #1a1a1a; font: 15px/1.4 system-ui, sans-serif; }
  figure { box-sizing: border-box; width: 100vw; height: 100vh; margin: 0; padding: 32px 40px; display: grid; grid-template-rows: auto 1fr auto; gap: 20px; }
  h1 { margin: 0; font-size: 24px; line-height: 1.25; font-weight: 650; }
  .rows { display: grid; align-content: center; gap: 14px; }
  .row { display: grid; grid-template-columns: 9em 1fr; align-items: center; gap: 12px; }
  .track { display: flex; align-items: center; gap: 8px; }
  .bar { height: 26px; background: #9aa3ad; }
  .row.key .bar { background: #0b6bcb; }
  .row.key { font-weight: 650; }
  .value { font-variant-numeric: tabular-nums; }
  .note { color: #5a6470; font-size: 13px; }
  small { color: #5a6470; font-size: 12px; }
  @media (max-width: 480px) {
    figure { padding: 20px 16px; gap: 14px; }
    h1 { font-size: 19px; }
    .row { grid-template-columns: 1fr; gap: 2px; }
    .note, .row.minor { display: none; }
  }
</style>
<figure>
  <h1>The central branch lends more than the next two together</h1>
  <div class="rows">
    <div class="row key"><span>Central</span><span class="track"><span class="bar" style="width: 78%"></span><span class="value">46,800</span></span></div>
    <div class="row"><span>Riverside</span><span class="track"><span class="bar" style="width: 40%"></span><span class="value">24,100</span></span></div>
    <div class="row"><span>Hillside</span><span class="track"><span class="bar" style="width: 31%"></span><span class="value">18,700</span></span></div>
    <div class="row minor"><span>Harbour</span><span class="track"><span class="bar" style="width: 15%"></span><span class="value">9,200</span></span></div>
    <p class="note">Loans of printed books; renewals are not counted.</p>
  </div>
  <small>Source: lending system export, 31 December 2026</small>
</figure>
</html>
```
