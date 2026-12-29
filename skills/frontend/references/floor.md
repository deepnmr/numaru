# The least a build must reach

Numbers and habits for every page, whatever its style. Read them off the rendered page (computed values), not off the source: `node <visual-qa>/scripts/measure.mjs <address>` does it for sizes, lines, contrast and the boxes of controls. `/visual-qa` checks them again.

Two kinds. Lines with **always** hold under every style; `DESIGN.md` may ask for more, never for less. All others hold until the request, a model to follow, or the style guide or brand you chose says otherwise about that very point. Then write the exception into `DESIGN.md`, so that a reviewer can tell choice from habit.

The numbers for text and distances, the list of what the browser draws and several of the habits below follow the craft floor of [Impeccable](https://github.com/pbakaus/impeccable) (Copyright 2025 Paul Bakaus, Apache License 2.0), told in other words and changed; see NOTICE.

## 1. What the browser draws by itself (always)

It has a design only if you give it one, in both themes, from the colors of `DESIGN.md`. What does not occur on the page is left out.

| Part | Set |
|---|---|
| chosen text | `::selection` with a faint accent as ground and the main ink |
| text cursor | `caret-color` in fields |
| scroll bars that stay visible | `scrollbar-color`, `scrollbar-width: thin`; never add one |
| keyboard focus | `:focus-visible` with an outline of 2px and an offset, visible on every ground |
| underlines | `text-underline-offset` between 0.15em and 0.25em |
| numbers in columns, or that change | `font-variant-numeric: tabular-nums` |

## 2. Text and distances

| What | Least |
|---|---|
| Steps of headings (**always**) | from step to step, and from the smallest heading to body text, 1.25 times the size. Body, small text and labels may lie closer if weight, color or case differs too |
| Line of running text (**always**) | 65 to 75 characters on the desktop, 45 or more on the phone |
| Korean (**always**) | line height 1.35 or more; `word-break: keep-all` for headings and labels; `lang="ko"` |
| Room above a heading | 1.5 times the room below it |
| Room between groups | twice the room inside a group |
| Largest heading | 6rem, and no more than three lines with the real text |
| Spacing of letters | not below -0.04em; 0 in running text |
| Controls (**always**) | the same box in every state. The border is there at rest, transparent; symbol, text and progress change inside room that is always kept; hover and focus change neither padding, weight nor size |
| Targets (**always**) | 44 by 44 pixels for fingers, 24 by 24 for a mouse; enlarge the area, not the symbol |

## 3. What generated pages do when nobody decided

Leave these out of the first draft. `scripts/draft-guard.mjs` finds the first four in the source; the rest needs your eyes.

- **Colored line on one side of a box,** or an accent outline around a rounded card, as decoration or as a sign of state. An accent underline below a heading, tab or link belongs here too. Instead: a tint of the ground, the heading in the accent ink, a check mark, more room. Fine are the ring of the keyboard focus, a field with a wrong value, neutral lines of 1px, lines of tables and the neutral line of a quotation.
- **Advertising.** "Seamless", "effortless", "powerful", "smart", "at a glance", 한눈에, 손쉽게, 스마트한, 효율적으로, 간편하게. Say the fact or say nothing.
- **Badge without a state** ("New", "AI"), and emoji as symbols.
- **Boasting numbers** ("10x", "500+", "24/7"). A figure gets a tile only if somebody acts on it.
- **Invented proof.** Opinions, names of customers, ratings, numbers of users and prices come from the project. Otherwise leave the place out, or leave it empty and marked for the owner.
- **Small label above every heading, a sentence below every heading, a symbol in a tile above each card, cards inside cards, one giant number with small ones around it.**
- **The same trick again and again:** a word with a gradient, a picture, an italic line. Once, where it means something.
- **The same fact twice:** banner and note, tile and table row, label and example in the field.
- **Yesterday's surfaces:** glass and blur, soft dents, clouds of color, heavy shadows, a glow without direction. They need a request or a model that has them. A shadow falls downwards and is soft.
- **Grey text on a colored ground.** Take a shade of that color.
- **Typewriter letters to look technical.** They are for code, data and measures.
- **Props:** tilted devices, floating cards, sparkles, coordinates. A picture of the product shows a real state of it, large enough to read.
