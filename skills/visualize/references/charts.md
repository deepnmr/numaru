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

## Korean, Japanese and Chinese

Fonts without these scripts render empty boxes. Behind the host's `--font-sans`, keep a stack that covers them on each
system: `system-ui, -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans CJK KR", sans-serif`.
SVG `<text>` needs the same stack, or the labels move into HTML. In the pictures, look for boxes and for words split in
the middle; `word-break: keep-all` keeps Korean words whole.

## The look is part of the work

Go through every picture `preview.mjs` made and ask: can every label be read in full, are there boxes or garbled
characters, does anything overlap, and does the chart really show what its heading claims? Any "no" means repair and draw
again; a caveat in the reply does not fix a broken chart. This single pass finds almost every chart defect.
