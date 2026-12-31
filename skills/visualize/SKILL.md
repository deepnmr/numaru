---
name: visualize
description: "Makes one offline HTML page (chart, table, diagram, dashboard) for a reply, checked in both themes, or a still PNG for a document. Use before html_render, or when a page says it faster than prose."
---

# Visualize

The reader sees the page next to your words, in their own light or dark theme, for a few seconds. It is worth making only
when it says something faster than a paragraph could. What follows is about such pages in particular; how a page is
designed in general is the `frontend` skill's subject, so load that skill for it.

`DIR` means the folder of this file, as an absolute path. Everything of one page (the HTML, its query, the pictures) goes
into `.numaru/visualize/<slug>/`.

**Is it for a document, a paper or a deck instead of a reply?** Then it is a still figure: a canvas of fixed size, fixed
colors, a PNG made on this computer by `node DIR/scripts/figure.mjs`, and a second, reduced drawing where it must also fit
a phone. Read [references/figure.md](references/figure.md) and follow that; of the steps below only the first (numbers)
holds there. Everything else in this file is about the page in a reply and stays as it is.

## Five steps

Nothing reaches the reader that you did not see in a picture first.

1. **Numbers.** Let an engine compute them: for real data the `data-scientist` skill (DuckDB or Polars), otherwise `sqlite3` or a short script. Choose the
   grain the question needs and save the query next to the page, because each figure shown must be traceable to it.
   [references/charts.md](references/charts.md) says which chart fits which question and what a figure must stand up to: the
   reader's days, unfinished periods, zero or missing, a second source, sums.
2. **Design.** Load `frontend` for order, type, distances and states. Its design-system step does not apply here: the
   rules below take its place, and the page has no colors or fonts of its own; it wears the host's theme.
3. **One file.** Write a single HTML file that keeps the rules below. The skeleton in
   [references/page.md](references/page.md) already does.
4. **Pictures, then repairs.** First `node <frontend>/scripts/draft-guard.mjs <page.html>`, until it finds nothing (`<frontend>`: the folder of that skill, beside this one). Then run
   `node DIR/scripts/preview.mjs <page.html> --widths 720,390 --themes light,dark`.
   It draws the page at the width of the reply (take 720 if unknown) and at 390, in both themes, plus once with scripts off,
   and refuses every request. `read` each picture and go through `problems`: console messages, requests, colors or fonts
   that bypass the tokens, overflow, a page that is blank without scripts, weak contrast, cut or overlapping text, bars of a wrong
   length, a series with two colors. `measured` counts the bars, points and series it could check. Is it 0 for a chart, add
   the `data-` names of the skeleton: no eye sees that a bar is a tenth too long. Repair and run it again until both are clean.
   No browser for it: `nmr browser install`. If that is impossible, `html_render` shows only the light theme; say that the
   dark one went unchecked.
5. **Deliver.** `html_render` with the page's `path`, the reply's width and the measured height (`show` in the preview's
   answer), and the path for the reader to open. Your text then adds only what the page leaves out.

## Rules for the page

- **Offline.** Scripts, styles, fonts and images are all inside the file (images as `data:`). Hosts and `html_render` refuse
  outside requests, and a chart library from a CDN then draws nothing. Without a library you can inline, write the SVG by hand.
- **The host's theme.** Every color comes from a token: `--background`, `--foreground`, `--muted`, `--muted-foreground`,
  `--card`, `--border`, `--primary`, `--accent`, `--destructive`, `--warning`, `--success`, series `--chart-1` to
  `--chart-6`; type and shape from `--font-sans`, `--font-mono`, `--radius`. A host that sets them gives both themes and
  live switches; a fixed color follows neither. numaru's renderer sets none and other hosts only some, so each use carries a
  fallback for light and dark: `var(--chart-2, light-dark(#0d9488, #2dd4bf))`, with `color-scheme: light dark` on `:root`.
  The page never assigns these names itself.
- **Inside the reply.** Full width, no outer margin, frame or header bar. Charts have a fixed height in pixels that does not
  scale with the width. An SVG stretched by `preserveAspectRatio="none"` distorts its letters, so labels sit in HTML next to
  it, positioned in percent.
- **Scripts optional.** Some hosts first show the page with scripts disabled until the reader starts them. Draw the figure
  in markup or SVG; scripts may only add interaction.
- **Readable without a pointer.** Main values stand in the chart or in a table below it; hovering adds nothing new.
- **Show the arithmetic.** A quiet "How this was computed" section holds the query or aggregation. A caveat that changes
  the meaning of a number (rows left out, an unfinished period, few cases) stands beside that number, and so does the second source it was checked against.
- **Empty and failed are designed too.** No rows or a failing query get a message in the page's own style, never a blank area.
- **Links.** Hosts ask the reader before opening one and show its full address. No data in addresses.

## Last look

- Does the title say the finding instead of naming the data set?
- Do axes name their units, do numbers line up (tabular figures) at a fitting precision, and does nothing clip at 390 px?
- Is each unfinished period marked where it is drawn, and is zero told from "no data"?
- Do the totals equal their parts, and is the same number rounded the same way everywhere?
- Can the series be told apart in both themes, and is `problems` empty, console included?
- Are all pictures from the latest preview, made after the last edit?
