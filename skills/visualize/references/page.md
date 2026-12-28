# The page

A skeleton that already keeps every rule of the skill: theme tokens with fallbacks for both themes, no network, fixed chart
heights, labels in HTML, tabular numbers, the computation shown, an empty state in the same language, and a figure that is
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
    --v-two: var(--chart-2, light-dark(#0d9488, #2dd4bf));
    --v-bad: var(--destructive, light-dark(#c62f3b, #ff7b84));
  }
  body { margin: 0; background: var(--v-bg); color: var(--v-fg); font: 14px/1.45 var(--font-sans, system-ui, -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif); }
  h1 { font-size: 16px; margin: 0 0 4px; }
  .sub, .how, .note { color: var(--v-quiet); font-size: 12px; }
  .bars { display: grid; grid-template-columns: minmax(64px, max-content) 1fr max-content; gap: 6px 10px; align-items: center; margin: 12px 0; }
  .bar { height: 14px; background: var(--v-soft); border-radius: var(--radius, 6px); overflow: hidden; }
  .bar > span { display: block; height: 100%; background: var(--v-one); }
  .bar > span.now { background: var(--v-two); }
  .num { font-variant-numeric: tabular-nums; text-align: right; }
  .empty { border: 1px dashed var(--v-line); border-radius: var(--radius, 6px); padding: 16px; color: var(--v-quiet); }
  details.how summary { cursor: pointer; }
  pre { margin: 6px 0 0; font: 12px/1.4 var(--font-mono, ui-monospace, "SF Mono", Menlo, monospace); white-space: pre-wrap; }
</style>
<h1>Refunds doubled in March</h1>
<p class="sub">Refunded orders per month, 2026, all stores</p>
<div class="bars" role="img" aria-label="Refunded orders: January 212, February 230, March 468">
  <span>January</span><div class="bar"><span style="width: 45%"></span></div><span class="num">212</span>
  <span>February</span><div class="bar"><span style="width: 49%"></span></div><span class="num">230</span>
  <span>March</span><div class="bar"><span class="now" style="width: 100%"></span></div><span class="num">468</span>
</div>
<p class="note">March counts until 28 March: the window is partial.</p>
<div class="empty" hidden>No refunds in this period. The query ran and returned no rows.</div>
<details class="how"><summary>How this was computed</summary>
<pre>SELECT date_trunc('month', refunded_at) AS month, count(*) AS refunds
FROM orders WHERE refunded_at &gt;= '2026-01-01' GROUP BY 1 ORDER BY 1</pre></details>
</html>
```

Notes on the parts:

- The `--v-*` names are the page's own short names for host tokens. Each says the token first and a fallback for light and
  for dark second. Never set a host token (`--background`, `--chart-1` ...) yourself: that hides the host's value.
- Bars are widths in percent of the largest value, so the chart stays fluid while its height stays fixed. For lines and
  scatter use an SVG with a `viewBox` and fixed `height`; text stays in HTML beside it, placed by percent, or in an SVG
  that keeps its aspect ratio.
- Series colors: `--chart-1` to `--chart-6` in that order. Color only the series that carries the finding when there are
  many; keep the rest `--v-quiet`.
- For an error, show the same box as the empty state with what failed ("The query failed: column refunded_at missing").
- A link opens only after the reader confirms its full address in the app. Put no data into link addresses.
- Scripts may add interaction (a tooltip, a sort) after the figure is drawn in markup; they must not draw it.
