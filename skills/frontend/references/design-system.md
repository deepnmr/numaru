# How `DESIGN.md` is built

It lies in the project's root and is the only place where looks are decided. Eight sections, none left out; section 0 only for new work. Numbers below are a start, not a prescription: replace them with those of your sources.

```markdown
# <Project>: design

## 0. Research
- Library: <2-3 candidates>, taken <style guide> and <brand design>, because <reason>
- Real products: <n> searches, <m> screens looked at: <what their layout taught>
- Spatial pattern: <name> for <problem>; <element> scrolls
- Drafts: <paths>, model is <path>
- Left out: <what>, <why>

## 1. Mood
How it feels to use, in one paragraph, and the one visual idea people will know it by.

## 2. Color
| Role | Name | Light | Dark | For |
Surfaces: ground, second, raised. Text: main, second, faint. Lines: normal, soft. Accent: rest, hover.
States: good, careful, wrong, notice.
Rules: Accent marks the one or two likeliest actions, as their ground, never as decoration. No color outside this table.

## 3. Type
| Level | Size | Weight | Line | Spacing | For |
Families: main, code, and if needed a serif.

## 4. Distances and layout
Steps, greatest width, columns, margins, widths where the layout changes. One `Layout:` line per screen.

## 5. Parts
### <Name>
Structure, variants, steps used, states (rest, hover, pressed, focus, off, loading, empty, failed), keyboard and names
for screen readers, motion (with source and its calm version), layout (which primitive, who scrolls).
### Screen: <name>
Main action, order of importance, must be there, left out on purpose, table of states.

## 6. Motion
| Kind | Time | Curve | For |

## 7. Depth
One way: lines, shadows, tones, or a described mix. Values per level. Corner steps.

## 8. Access and debt
Level aimed at and its limits.
| Debt | Where | Why accepted, by whom | Until when |
```

## Values to start from

- **Type:** 48, 36, 28, 22 for headings with line heights from 1.1 to 1.4 and slightly tightened letters above 28; 18, 16, 14 for text at 1.5 to 1.6; 12 for labels; 11 in capitals with 0.08em. Text never below 14. Two families; a third needs a reason. A heading that runs to four lines is too large: `clamp()`.
- **Distances:** steps of 4: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96. Name what is *meant* (steps, content width, gaps). Leave mechanics as they are: `auto`, `%`, `min-content`, `clamp()`, `minmax()`, viewport and container units are not magic numbers. An uneven distance on purpose gets a note.
- **Widths:** 640, 768, 1024, 1280, 1536.
- **Motion:** press and switch 100 to 150 ms, ease-out. Panels and tabs 200 to 300 ms, ease-in-out. Entrances 400 to 600 ms, `cubic-bezier(0.16, 1, 0.3, 1)`. Tied to scrolling: linear.
- **Shadows:** `0 1px 2px` at 4%, `0 2px 8px` at 8%, `0 8px 24px` at 12% black. A surface rises only when size, shadow and highlight change together.
- **Corners:** for example 6, 12, 20 and full. A corner inside another is rounder by exactly the padding between: inner = outer minus padding.
- **Access:** WCAG 2.2 AA: 4.5 to 1 for text, 3 to 1 for large text; focus visible everywhere; all of it by keyboard.

## When something answers

| Event | Answer | When |
|---|---|---|
| Press, start of a drag | the thing itself changes | in the same frame |
| Controls that hover reveals | appear, and leave with the pointer | once the pointer rests, not as it passes |
| Work begins | control off or placeholder at once | a turning sign only after about a second |
| Long work | honest, even progress | one kind of sign from start to end |
| Result | the changed thing shows success; a failure stands beside it with its cause | a passing message only for what one cannot see there |

With `prefers-reduced-motion`, moving, zooming and depth become a fade. Fades, dragging and progress stay. Things that resize or change content go from the old shape to the new one, and nothing slides away under a pointer. Appearing on scroll uses `IntersectionObserver`.

## Making it

**New:** choose sources (`design.md`), take values, layout, parts, states and motion from them, join them for this product. Check color and type once with `search.md`. Describe only the parts you are about to build. Build the showcase page.

**From an existing interface:** read all styles. Which colors, sizes, distances, parts and states recur? Describe what **is**, not what you would like. List where the code departs from its own habit. Suggest a clean-up; do it only when asked.

## After every part

- [ ] No color, size or distance outside the file, no raw hex in code
- [ ] All states there; depth and corners as section 7 says
- [ ] Motion from section 6, with a calm version
- [ ] Used twice? Then it is in section 5
- [ ] Holds with nothing in it, a long name, a word without spaces; one column at 390 without sideways scrolling
- [ ] Looked at in every state before a page used it
- [ ] New debt written down the moment it was accepted

## Keep it small

Add a part when it is used twice, a color for a new meaning, a step when none fits, and when the user changes direction. Not for a single place, an experiment or "perhaps later". A design file that grows every week is losing its use; each line must take a doubt away.
