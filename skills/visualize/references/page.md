# The page

A skeleton that already keeps every rule of the skill: theme tokens with fallbacks for both themes, no network, fixed chart
heights, bars that say what they stand for, labels in HTML, tabular numbers, the computation shown, an empty state in the same language, and a figure that is
there without scripts. Replace the data and the finding; keep the structure. `preview.mjs` reports no problem for it.

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Refunds doubled in March</title>
<style>
  :root {
    color-scheme: light dark;
    --v-bg: var(--background, light-dark(#ffffff, #111318));
    --v-fg: var(--foreground, light-dark(#17181c, #e8e9ed));
    --v-quiet: var(--muted-foreground, light-dark(#5d6270, #9aa0ad));
    --v-line: var(--border, light-dark(#e1e3e8, #2a2e37));
    --v-soft: var(--muted, light-dark(#f2f3f5, #1c1f26));
    --v-one: var(--chart-1, light-dark(#2f5bd3, #7ea2ff));
    --v-bad: var(--destructive, light-dark(#c62f3b, #ff7b84));
  }
  body { margin: 0; background: var(--v-bg); color: var(--v-fg); font: 14px/1.45 var(--font-sans, system-ui, -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif); }
  h1 { font-size: 16px; margin: 0 0 4px; }
  .sub, .how, .note { color: var(--v-quiet); font-size: 12px; }
  .bars { display: grid; grid-template-columns: minmax(64px, max-content) 1fr max-content; gap: 6px 10px; align-items: center; margin: 12px 0; }
  .bar { height: 14px; background: var(--v-soft); border-radius: var(--radius, 6px); overflow: hidden; }
  .bar > span { display: block; height: 100%; background: var(--v-one); }
  .bar > .now { background: repeating-linear-gradient(135deg, var(--v-one) 0 3px, var(--v-soft) 3px 6px); }
  .num { font-variant-numeric: tabular-nums; text-align: right; }
  .empty { border: 1px dashed var(--v-line); border-radius: var(--radius, 6px); padding: 16px; color: var(--v-quiet); }
  details.how summary { cursor: pointer; }
  pre { margin: 6px 0 0; font: 12px/1.4 var(--font-mono, ui-monospace, "SF Mono", Menlo, monospace); white-space: pre-wrap; }
</style>
<h1>Refunds doubled in March</h1>
<p class="sub">Refunded orders per month, 2026, all stores</p>
<div class="bars" role="img" aria-label="Refunds doubled: January 212, February 230, March 468 until the 28th">
  <span>January</span><div class="bar" data-axis="x" data-axis-max="468"><span data-value="212" data-series="refunds" style="width: 45.3%"></span></div><span class="num">212</span>
  <span>February</span><div class="bar" data-axis="x" data-axis-max="468"><span data-value="230" data-series="refunds" style="width: 49.1%"></span></div><span class="num">230</span>
  <span>March, until the 28th</span><div class="bar" data-axis="x" data-axis-max="468"><span class="now" data-value="468" data-series="refunds" data-partial style="width: 100%"></span></div><span class="num">468</span>
</div>
<p class="note">Months in Seoul time. The bookkeeping counts 910 refunds for the same period, as here.</p>
<div class="empty" hidden>No refunds in this period. The query ran and returned no rows.</div>
<details class="how"><summary>How this was computed</summary>
<pre>SELECT date_trunc('month', refunded_at) AS month, count(*) AS refunds
FROM orders WHERE refunded_at &gt;= '2026-01-01' GROUP BY 1 ORDER BY 1 -- session time zone Asia/Seoul</pre></details>
</html>
```

Notes on the parts:

- The `--v-*` names are the page's own short names for host tokens. Each says the token first and a fallback for light and
  for dark second. Never set a host token (`--background`, `--chart-1` ...) yourself: that hides the host's value.
- **Bars are HTML elements**, sized in percent of a plot with a fixed height (or, sideways, of a track), so nothing is stretched. For lines and
  scatter use an SVG with a `viewBox` and fixed `height`; text stays in HTML beside it, placed by percent, or in an SVG
  that keeps its aspect ratio.
- **Say what is drawn, so that it can be measured.** `data-axis-max="600"` stands on the plot, the element whose height is the
  end of the axis (with `data-axis="x"` its width). `data-value="468"` stands on each bar or segment inside it, together with
  `data-point` on the marks of a line. `data-series="refunds"` stands on everything in the color of that series, also on its
  sample in the legend, and `data-partial` on the bar of a period that is not over.
- Labels along the axis stand centered below their mark, but the first begins at the left edge of the plot and the last ends
  at the right one. Otherwise both are cut off at 390.
- One class for one role, with the name of its chart in front (`.refunds .bar`). A short class such as `.k` that a tile and
  a bar share changes both.
- Every value that matters is written in the chart, or in a table inside a closed `<details>` below it. What only a pointer
  brings up is lost on a phone and in a picture. The `aria-label` tells the finding and the main values.
- Series colors: `--chart-1` to `--chart-6` in that order. Color only the series that carries the finding when there are
  many; keep the rest `--v-quiet`.
- For an error, show the same box as the empty state with what failed ("The query failed: column refunded_at missing").
- A link opens only after the reader confirms its full address in the app. Put no data into link addresses.
- Scripts may add interaction (a tooltip, a sort) after the figure is drawn in markup; they must not draw it.
