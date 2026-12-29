# Choosing the chart, and the bar it must clear

Draw when the user wants a chart, or when the answer has a form that sentences carry badly: movement over time, how values
spread, many categories side by side, two measures moving together. If one figure or a five-row table already answers,
show that; anything more only dilutes it.

## From the question to the form

| The question | The form |
|---|---|
| What happened over time? | a line against a time axis |
| Which groups are biggest? | horizontal bars, longest first |
| How are the values spread? | a histogram with deliberate bins, or one box per group |
| Do two measures move together? | points on two axes; add a fitted line only if it helps reading |
| What are the parts of a whole? | stacked or 100 percent bars; a pie only with at most four parts |
| Many series over time? | one small chart per series, not a knot of lines |

## Every chart, every time

- The heading carries the result ("Tickets fell by a third after the fix"), not the table's name.
- Each axis says its unit. Ticks stay sparse enough to read: short dates, long names cut or wrapped.
- Fit the reading place: about the reply's width, a fixed height (roughly 180 to 320 pixels for one chart), and no part
  cut off at 390 pixels.
- With two or three series, name each line at its end or put the legend into empty chart space. With more, draw the
  context grey and give color only to the series the answer is about.
- No rainbow scales, no 3D. Bars of categories are ordered by size, never alphabetically.
- Figures in tabular digits and with sensible precision (12.4 percent, not 12.4137).

- A share of less than about 5 percent cannot be read as a layer of a stacked bar. Give it a line or bar of its own, or
  write its label beside it.

## Figures that hold

Check these before the chart is drawn; a clean picture of a wrong number is worse than none.

- **Days as the reader has them.** Cut days, weeks and months at midnight where the reader lives, not in UTC, and name the
  zone next to the axis. You do not know where that is: take the zone of this computer and say so.
- **A period that is not over** is marked on its own bar or point, with a lighter or hatched fill and a word such as "until 15:30".
  Left unmarked it reads as a drop. A sentence elsewhere on the page is not enough.
- **Zero is not missing.** A counted zero is drawn as zero, with its 0. Where nothing was recorded there is a gap and the
  words "no data", and no average or total runs over it silently.
- **The label names the time that was asked for.** The last 30 days are not "this month".
- **A second way to the same number.** Compute the most important figure once more from another source: a raw count, another
  table, the system's own overview. Say beside the chart that it agrees, or by how much it does not. If there is no
  second source, say that.
- **Sums and shares.** A total is the sum of the parts shown with it. Both halves of a share count the same thing, and the
  text says which: "3.2 percent of requests". One number is rounded in one way wherever it stands.
- **One color, one meaning.** A series keeps its color in every chart of the page. `--destructive` and `--success` are for
  states and never for a series.

## Korean, Japanese and Chinese

Fonts without these scripts render empty boxes. Behind the host's `--font-sans`, keep a stack that covers them on each
system: `system-ui, -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR", sans-serif`.
SVG `<text>` needs the same stack, or the labels move into HTML. In the pictures, look for boxes and for words split in
the middle; `word-break: keep-all` keeps Korean words whole.

## The look is part of the work

Go through every picture `preview.mjs` made and ask: can every label be read in full, are there boxes or garbled
characters, does anything overlap, and does the chart really show what its heading claims? Any "no" means repair and draw
again; a caveat in the reply does not fix a broken chart. This single pass finds almost every chart defect.
