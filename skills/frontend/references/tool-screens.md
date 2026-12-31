# Small tools and table screens

For a screen that is one tool: a few filters, a table or list, a total. A lookup, a report of one data set, an admin
list, a calculator. The measure of `SKILL.md` holds as it stands; this text says how such a screen meets it at 390 without
becoming a landing page. `floor.md` stays in force for everything not named here.

## 1. The tool comes first

- The first thing on the screen is the control the visitor came for, with its result under it. No hero, no introduction,
  no row of summary cards above the table unless the request names them. One line of title is enough.
- The result is visible without scrolling at 390 by 844, or at least its first rows and the total. If it is not, take away
  from above it before making anything smaller.
- Decoration is the last thing added and the first removed: no picture, gradient or icon that the task does without.

## 2. A group of filters that reflows

Choices that exclude each other and are few (up to about eight) are a segmented group, not a row of chips that wraps
unevenly and not a strip that scrolls sideways.

- Lay the group out as a grid and choose the number of columns so that every row is full: six choices are 3 by 2 on a
  phone and 6 by 1 where there is room; four are 2 by 2, then 4 by 1; eight are 4 by 2 or 2 by 4. Let the room of the
  group decide (`@container`), not the window.
- A count that leaves a rest (five, seven) gets no ragged last row: the choice "All" spans the row, or the group becomes
  a `<select>`.
- The segments are joined: one outer edge, lines of one pixel between them, no gaps and no pill for each. The chosen one
  is told by its ground **and** its weight, never by color alone, and it keeps its box (no thicker edge, no growth).
- Each segment is a `<button>` with `aria-pressed` inside an element with `role="group"` and a name. Each is at least 44
  pixels high and wide at every width; a label that does not fit is shortened in words, not in size.
- More than about eight choices, or choices that combine: a `<select>`, checkboxes in a sheet, or a search field.

## 3. Density without cards

- Rows are separated by lines of one pixel in the border color. A card around every row, or around the table, costs a
  third of a phone's width and says nothing.
- Three sizes of type carry such a screen: the title, the body of rows and controls (16 pixels on a phone, never less in
  a field), and one smaller size for units, captions and the note under the total. A fourth size needs a reason in
  `DESIGN.md`.
- Numbers are tabular and right-aligned, with the unit in the head of the column. The total is a row of the table
  (`<tfoot>`), not a separate panel.
- At 390 the table stays a table as long as its columns fit. Drop the column that can be derived, then shorten heads,
  and only then turn rows into stacked pairs. It never scrolls sideways without a visible sign.

## 4. What may not be lost for it

Density is not paid for with access. After every tightening check again:

- targets of 44 by 44 for fingers (`floor.md`, section 2), also for sort heads and row actions;
- both themes, through the tokens of `DESIGN.md` or `light-dark()`: a dense screen with fixed light colors is a defect;
- a visible focus on every segment, and the keyboard reaching them in reading order;
- empty and failed states of the table (`states.md`): "no rows for this filter" with a way back to "All".

Then `node <visual-qa>/scripts/measure.mjs <page>` as in `SKILL.md`; its `defects` stay empty.

## 5. A start

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Loans by branch</title>
<style>
  :root { color-scheme: light dark; --ground: light-dark(#ffffff, #111418); --ink: light-dark(#15181c, #eef1f4); --quiet: light-dark(#59626d, #a3adb8); --line: light-dark(#d5dae0, #343b44); --chosen: light-dark(#e6ecf3, #263241); --focus: light-dark(#0b57c4, #8ab8ff); }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 16px; background: var(--ground); color: var(--ink); font: 16px/1.45 system-ui, sans-serif; }
  main { max-inline-size: 44rem; margin-inline: auto; container-type: inline-size; }
  h1 { margin: 0 0 12px; font-size: 1.25rem; line-height: 1.3; }
  .segments { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: var(--line); gap: 1px; }
  @container (min-width: 36rem) { .segments { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
  .segments button { min-block-size: 44px; min-inline-size: 44px; padding: 8px 6px; border: 0; background: var(--ground); color: var(--ink); font: inherit; cursor: pointer; }
  .segments button[aria-pressed="true"] { background: var(--chosen); font-weight: 650; }
  .segments button:focus-visible { outline: 2px solid var(--focus); outline-offset: -3px; }
  table { inline-size: 100%; margin-block-start: 16px; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { padding: 12px 4px; border-block-end: 1px solid var(--line); text-align: start; font-weight: 400; }
  thead th { color: var(--quiet); font-size: 0.875rem; }
  th.number, td.number { text-align: end; }
  tfoot th, tfoot td { border-block-end: 0; font-weight: 650; }
  .note { margin: 8px 0 0; color: var(--quiet); font-size: 0.875rem; }
</style>
<main>
  <h1>Loans by branch</h1>
  <div class="segments" role="group" aria-label="Period">
    <button type="button" aria-pressed="true">All</button>
    <button type="button" aria-pressed="false">Q1</button>
    <button type="button" aria-pressed="false">Q2</button>
    <button type="button" aria-pressed="false">Q3</button>
    <button type="button" aria-pressed="false">Q4</button>
    <button type="button" aria-pressed="false">Dec</button>
  </div>
  <table>
    <thead><tr><th scope="col">Branch</th><th scope="col" class="number">Loans</th><th scope="col" class="number">Share, %</th></tr></thead>
    <tbody>
      <tr><th scope="row">Central</th><td class="number">46,800</td><td class="number">47.4</td></tr>
      <tr><th scope="row">Riverside</th><td class="number">24,100</td><td class="number">24.4</td></tr>
      <tr><th scope="row">Hillside</th><td class="number">18,700</td><td class="number">18.9</td></tr>
      <tr><th scope="row">Harbour</th><td class="number">9,200</td><td class="number">9.3</td></tr>
    </tbody>
    <tfoot><tr><th scope="row">Total</th><td class="number">98,800</td><td class="number">100.0</td></tr></tfoot>
  </table>
  <p class="note">Printed books; renewals are not counted.</p>
</main>
<script>
  const group = document.querySelector(".segments");
  group.addEventListener("click", (event) => {
    const chosen = event.target.closest("button");
    if (!chosen) return;
    for (const button of group.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button === chosen));
  });
</script>
</html>
```

The script only moves the mark; in a product the same press filters the rows and the total, and says so when none are left.
