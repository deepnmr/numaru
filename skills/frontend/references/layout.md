# Layout that holds with real content

Goes on top of any style. It says where things stand and what scrolls, never how they look.

For screens with fixed areas: dashboards, settings, mail, lists with a detail, split panes. And for any page that was fine until the content came.

## 1. Who scrolls

Answer in `DESIGN.md` before you write styles:

- Which **one** element scrolls up and down in this area?
- What stays: head, side, foot, tool bar?
- From which ancestor does the scrolling element get its limited height? Without one it grows instead of scrolling.

A second scrolling element in the same area needs a task one can name. A screen-high frame takes `100dvh`, not `100vh`. Decide between "the page scrolls and something sticks" and "the frame stands and its body scrolls"; one area does not do both.

## 2. Two rules that fail silently

They look right until there is content.

**Frame with a scrolling body**

```css
.frame { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; block-size: 100dvb; }
.frame > .body { min-block-size: 0; overflow: auto; }
```

Children of a grid or a flex box do not become smaller than their content by themselves. `min-block-size: 0` allows it. If it is missing, the foot is pushed off the screen and nothing scrolls. It must be on **every** level between the frame and the scrolling element.

**Grid that finds its own columns**

```css
.cards { display: grid; gap: var(--gap); grid-template-columns: repeat(auto-fit, minmax(min(16rem, 100%), 1fr)); }
```

Without the inner `min()`, a column stays 16rem wide in a box of 12rem and the page scrolls sideways. `auto-fit` stretches the last row, `auto-fill` keeps empty columns.

## 3. Names for shapes

Use these words in `DESIGN.md` and in tasks for helpers.

| Name | What it does | How |
|---|---|---|
| stack | even distance downwards | flex column, `gap` |
| cluster | row that wraps: tags, actions | `flex-wrap`, `gap` |
| measure | text of readable width | `max-inline-size: 65ch` |
| sidebar | narrow beside wide, below each other when tight | flex-wrap, fixed basis, least width for the wide one |
| switcher | equal parts, side by side or all stacked, without a media query | flex basis computed from the container |
| cover | something in the middle between head and foot | rows `auto 1fr auto` |
| frame-ratio | picture in a fixed ratio | `aspect-ratio`, `object-fit` |
| reel | row that scrolls sideways | `overflow-x`, `scroll-snap`; reachable by keyboard |
| overlay | something over its parent | absolute; order in the document stays |
| pile | layers in one place | one grid cell for all |
| app-frame | fixed bars, scrolling body | section 2 |
| side-nav | navigation stands, main part scrolls | columns `auto minmax(0, 1fr)` |
| list-detail | list beside what is chosen | two columns, each with its own scrolling |
| sticky-aside | note stays while one reads | `position: sticky`; the page scrolls |

Choose by the shape of the problem, not by the kind of product. Settings and documentation are both side-nav; mail and a file browser both list-detail. Do not press a landing page's structure onto a tool.

## 4. What does it react to?

- To the room the part itself has: `container-type: inline-size` and `@container`. More often right than one thinks, because a part does not know where it will stand.
- To the window: `@media`, for the frame of the page.
- To neither: shapes that adapt by themselves. Prefer them.

Name widths after what happens (`wide`), not after devices.

## 5. Try it with bad content

| Content | Must |
|---|---|
| none | keep its shape and say something |
| name of forty letters | wrap or end in an ellipsis, by decision |
| long paragraph | keep to the measure |
| address without spaces | `overflow-wrap: anywhere` and `min-inline-size: 0` |
| window of 390 | one column, nothing to scroll sideways |
| writing from right to left, if supported | mirror, through `margin-inline`, `inset-inline-start` and the like |

Give `/visual-qa` pictures of these, not only of the sample data.
