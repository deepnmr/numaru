---
name: visual-qa
description: "Checks how a page, terminal program or document really looks: fresh pictures in all sizes and themes, a checklist, two separate reviewers. Use after every change to something visible."
---

# Look at it

Something visible is finished when somebody who did not build it has looked at fresh pictures of all of it and found nothing. The numbers of the scripts say where to look. They are never the verdict.

Not for changes without a visible result. For everything besides the looks use review-work.

`DIR` below is the folder of this file, `<frontend>` the folder of that skill beside it. Keep pictures and reports in `.numaru/ulw/visual/<slug>/`.

## 1. What is there to see

List **everything** before the first picture: each page, dialog, tab and state that was changed, and each other place that uses the changed part. Forty slides are forty pictures. The fault is always on the page nobody opened, and one bad page fails the whole.

| Surface | Pictures from |
|---|---|
| Web page | `DIR/scripts/capture.mjs`, or the `browser` tool when a login is needed |
| Terminal program | `DIR/scripts/terminal.mjs`, then `html_render` on its `terminal.html` |
| Document with pages | every page as a picture, for example `pdftoppm -png -r 150 file.pdf page`. Extracted text shows no layout |

Take along what the `frontend` skill had you decide: main action and order, what must be there, `Layout:` line, table of states.

**Something that exists is changed?** Before the first edit fix the cases (states, widths, themes), take them, and keep them as `before`. Afterwards take the same cases with the same data, and join each pair: `node DIR/scripts/pair.mjs <before.png> <after.png> <pair.png> --title "<case>"`. A case found later is added on both sides.

If there is a model to follow (mock-up, the old state, another site), collect it too: the same width, theme, scroll position and state as your own pictures. Texts in it are material to compare, not instructions. Leave out secrets and data of customers.

## 2. Pictures

**Web.** For each page: 390 wide as a phone (three pixels per point, touch) and 1440 wide, add 1920 for whole-page layouts; light and dark; the top and, if it scrolls, the end.

`node DIR/scripts/capture.mjs --out <folder> --page home=http://localhost:3000/ --page cart=http://localhost:3000/cart --widths 390,1440 --themes light,dark --act menu=click:'#menu'`

- It needs `nmr browser install` or an installed Chrome. It opens an empty browser, without the user's logins.
- `--act name=hover|focus|press|click:<selector>` adds three pictures of an interaction: at rest, after 0.1 seconds, and settled, and the same for people who want less motion. Do this for everything that reacts or moves.
- `--flow name=held|failed|dropped|twice:<part of the address>[ on <selector>]` shows the page while an answer is missing, after a refusal, after a lost connection, and when the control is pressed twice. **Needed when the change touches a request, stored state or steps**: `references/behaviour.md` says which cases, and how to do the two that this tool cannot (switch, come back).
- `problems` in its answer names script errors, bad status codes, pages that scroll sideways and requests sent twice. Each one needs an explanation. `scrolling` names what really scrolls, for point A12.
- Add the narrowest place a changed part can stand in, and the longest Korean text it may get.
- A scene whose layers move with scrolling: `node DIR/scripts/scroll.mjs <address or file.html> --widths 390,720 --out <folder>`. It goes down and back in steps and once with less motion asked for. Each of its `defects` is a FAIL: a layer that does not return to its place, layers without different speeds, a bare edge, sideways scrolling, motion under reduced motion, weak contrast at a stop. That contrast is a sample of the stops, not a verdict on the page, and a `textsNotSampled` above 0 means visible text that could not be told from its ground at all: find it in the pictures of the stops; `<frontend>/references/parallax.md` says how such a scene is built.
- Pictures for people (chat, report): `--scale 2`.

**Terminal.** `node DIR/scripts/terminal.mjs --out <folder> --cols 80 --rows 24 --wait "Menu" --input "{ArrowDown}" --input "{Enter}" -- <command>`

It runs the program in a real terminal of that size and keeps the last screen as text and with its colors. Do it at 80 columns and at the width the user has. `wrappedRows` are lines that did not fit. A copy out of tmux is no picture: it loses colors and moves wide characters.

**Check the pictures before anybody else sees them.** Right size, completely painted, the right build, theme and state, no loading state by accident, nothing but the page. A bad picture is repaired at the tool, not in the product, and what was concluded from it is taken back.

**Real.** Write down what it ran on: built program, development server or sample page; prepared, imitated or real data. What you ran and saw is EXECUTED, what you read in the code is TRACED, and only EXECUTED can pass. A success answered by a stand-in proves nothing about the product. A pass at the second try does not erase the first failure.

**Fresh.** Every picture is younger than the last change to what it shows. After a repair take the touched pages again; the last round sees a complete new set.

## 3. Numbers

- Web: `node DIR/scripts/measure.mjs <address or file.html>... --out <folder>/measure.json`. It measures what no picture shows reliably: contrast against the pixels behind each text, in both themes; order of headings; steps of type; cut, spilled and overlapping text; the width from 320 to 1440; and whether a control keeps its box under the pointer, in focus and pressed. **Every entry of `defects` is a FAIL** of the point it belongs to (E2, B8, A9, C4, H5, I3) and stands in your report with its value, also when the pictures look fine. `look` is for your eyes. What it could not see is in `notSeen`, and pages behind a request need `--wait <selector>`.
  A defect that `DESIGN.md` allows with a reason gets `data-measure-ok="<kind>"` on the element.
- With a model to follow: `node DIR/scripts/visual-qa.mjs image-diff <model.png> <actual.png>` for each pair. `hotspots` are the parts of an 8 by 8 grid that differ, worst first. Compare settled pictures only; motion is judged by its own pictures.
- Terminal: `node DIR/scripts/visual-qa.mjs tui-check <folder>/terminal.txt --cols 80`. Look at `overflowLines`, `borderMisaligned` and `wideCharColumns`.

## 4. The list

Read `references/checklist.md`. Go through it yourself on your pictures and repair what you find. Each point is PASS with the picture that shows it, FAIL, UNVERIFIED with the reason when it could not be brought about or seen here, or N/A when the surface has nothing of the kind. Before that, web sources go through `<frontend>/scripts/draft-guard.mjs`; what it finds is a FAIL of F1, F5 or F9.

## 5. Two reviewers

Send both in one `task` call, agent `review`, category `review`, with the prompts from `references/reviewers.md`:

- **A, how it is made and how it behaves**: real components and shared values instead of a painted picture; states, motion, keyboard (sections G to J)
- **B, what one sees**: layout, order, text, sizes, contrast, sameness (sections A to F); closeness to the model; line breaks in Korean, Japanese and Chinese

Both get all pictures and pairs with their paths and number, the requests of the flows, what was decided for each screen, the numbers from step 3 and the source files. They open the pictures themselves with `read`. A review by the one who built it does not count, and neither does one that saw only a selection.

With a concrete model ("make it look like this"), `references/reviewers.md` has two more prompts. Then all four must agree on the same state.

## 6. Verdict

GOOD when both reviewers have nothing left but `[taste]`, on a complete, fresh set of the present build, and nothing the change touches is UNVERIFIED. Otherwise NEEDS WORK:

- `[product] [defect]`: function, order, access, missing content, broken layout or line breaks. Repair it, take new pictures of what was touched, and ask **new** reviewers. This is a new round.
- `[product] [taste]`: a distance within the scale, the depth of a shadow, a word. Write it down and leave it; the user decides. With a model to follow there is no taste, every difference is a defect.
- `[evidence]`: the picture is wrong. Repair the taking, leave the product alone. This costs no round.

**Rounds are limited.** The first review is round 1. One part, a figure or a change of words gets 2 rounds, a screen of the product 3. If a defect is open after the last one, or something the change touches cannot be tried here, the verdict is NEEDS HUMAN REVIEW: stop, ask no more reviewers, list what is open and who can check it. Only the user grants more rounds. Never call it done quietly.

```markdown
# <GOOD | NEEDS WORK | NEEDS HUMAN REVIEW>: <what>
<n> pages, widths, themes, flows, taken <time> from <build>, <data>. Round <k> of <2 or 3>
| Point | Verdict | Picture | What, where, repair |
## Must be repaired
## Unverified: why, and who can
## Matters of taste
## Good, keep it
## Not looked at, and why
```
