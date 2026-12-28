# Pages on paper

For reports as PDF, print styles, slides that get printed. The browser cuts your content into sheets whether you planned the cuts or not. Colors and type still come from `DESIGN.md`.

## 1. The sheet first

```css
@page { size: A4; margin: 2cm; }
@page :first { margin: 0; }      /* cover to the edge, without head and foot */
```

- Printing through Chrome's protocol: `preferCSSPageSize: true`, else its own paper size wins, and `printBackground: true`, else grounds are missing.
- Running heads and feet come from `headerTemplate` and `footerTemplate`, inside the margins of `@page`. A fixed element in the body does not do it.
- Sizes in `mm` and `pt`. `100vh` means nothing on paper.

## 2. Where it may be cut

| Rule | For |
|---|---|
| `break-before: page` | chapter on a new sheet |
| `break-after: avoid` | heading stays with what follows |
| `break-inside: avoid` | table with caption, picture with caption, note, short code: on the element around **all** of it |
| `orphans`, `widows` | at least 2 lines, 3 in dense text |

Protect only what cannot be read in two pieces. Paragraphs, long lists and tables over several sheets must be allowed to break. What is higher than a sheet is cut anyway.

## 3. The nearly empty sheet

Each rule is right and the result is wrong: a protected block does not fit at the bottom and moves to the next sheet as a whole. It was the last thing in its chapter, and the next chapter starts a new sheet. What remains is a hole at the bottom of one sheet and a lonely box on the next.

In this order: protect fewer blocks; do not tie an introduction to its block; let short chapters follow on the same sheet; move the block up a paragraph or shorten it by a line, which is a proper repair. You find the place by looking for sheets with much less on them than their neighbours, not by reading styles.

## 4. Do not trust it

Inside flex, grid and columns, `avoid` is often ignored. Turned, absolutely placed and clipped elements break differently or not at all. A rule counts once you have seen the sheet.

## 5. Look at every sheet

```bash
pdftoppm -png -r 150 report.pdf sheet
```

Open every picture: empty or nearly empty sheets, lonely blocks, tables cut in two, headings at the foot, cut-off text, missing heads. Extracted text shows none of that. Correct, print, look again. For a proper review use `/visual-qa`.
