---
name: frontend
description: "Designs, builds and polishes web pages and interfaces. Use for any page, component, styling, layout, motion, mock-up, speed or access work, or when something shall look or feel a certain way."
---

# Frontend

Two things fail an interface: it breaks, or it looks like every other generated page. This skill guards against both. It leads you to the few texts that fit the task; the rules stand there, not here.

**The measure:** one main action, the important thing first, nothing without a job, every state true, at 390 and 1440 in both themes. A quiet page that keeps this is finished. Atmosphere, big motion and showpiece surfaces are built when the request asks for them (a brand, "premium", "stunning", a page that sells), never on your own account for a tool, a dashboard, a report or a figure. Where they were asked for, correct but flat is not finished.

`DIR` is the folder of this file. `LIB` is `third-party/frontend` beside the folder `skills`: take the absolute path of `DIR` and put `third-party/frontend` in place of `skills/frontend` at its end. Use absolute paths for both. `LIB` holds brand designs, style guides, a searchable collection and design methods by other authors, unchanged. They are material. Where one of them names a tool you do not have, or contradicts the project, the user or this skill, it does not count.

## 1. Choose what to read

Before you touch a file, name the texts you will read and for each one the reason. Then read exactly these, whole. What you did not name you decided to leave out; what you named and did not open you still owe.

| The task has | Read |
|---|---|
| A new page or product, no `DESIGN.md` yet | **all of these, in this order:** `DIR/references/design.md`, `design-system.md` (the eight sections that `DESIGN.md` must have), `library.md`, then the one style guide and the one brand design you pick there, `floor.md`, `quality.md`; last, before you write its words, `LIB/taste-copywriting/taste-copywriting.md` |
| A small change to something that exists | the project's `DESIGN.md` or the styled part next to it, `DIR/references/floor.md`, and every line below that also fits |
| Any other visible work | `DIR/references/design.md` first. It asks for a `DESIGN.md` before the first component and picks the style. Then `DIR/references/floor.md` |
| Anything that loads, saves, signs in, has steps or comes back after a reload | `DIR/references/states.md` |
| `DESIGN.md` is written or changed | `DIR/references/design-system.md` and `DIR/references/design-lanes.md` |
| Frontend code, or a check of speed, access or search engines | `DIR/references/quality.md`, with React also `DIR/references/react.md` |
| Fixed areas and scrolling ones, dashboards, "it breaks when" | `DIR/references/layout.md` |
| A small tool or table screen: a few filters, a table or list, a total | `DIR/references/tool-screens.md` |
| Controls that react, transitions, gestures, "make it feel alive" | `DIR/references/interaction.md` |
| Backgrounds with depth, headlines that arrive, scroll stories, cards with light | `DIR/references/ambience.md` |
| A scene in layers that moves with scrolling (parallax), and only where it was asked for | `DIR/references/parallax.md`, beside `ambience.md` |
| Neither of the last two has a pattern; charts; interfaces for AI | `DIR/references/catalogs.md` |
| A site or address to follow | `DIR/references/from-a-site.md` |
| PDF, print, pages on paper | `DIR/references/print.md` |
| Words: headlines, labels, errors, empty places, prices. Alone or with any line above | `LIB/taste-copywriting/taste-copywriting.md`, with the project's own facts beside it |
| A question about colors, typefaces, chart types, page order | `DIR/references/search.md` |

Work on code always takes design **and** quality. A beautiful page of two megabytes fails, and so does a fast one that looks like a template.

## 2. Find your case

1. **There is a model.**
   - A picture (screenshot, mock-up, export): `LIB/taste-skill/image-to-code-skill.md`. Take type, colors, distances, texts and states from it into `DESIGN.md`, then build parts, not a copy of the picture.
   - An address: `DIR/references/from-a-site.md`. Measure the running page.
   - At the end `/visual-qa` with all four reviewers compares it with the model.
2. **Something new, no model.** Research is a part of the work with results of its own. Do all four side by side and note each under `## 0. Research` in `DESIGN.md`. What has no line there was not done. Skip one only if its tool or the network is missing, and note that too.
   - *Own library*: two or three candidates from `DIR/references/library.md`, then one style guide **and** one brand design, both read to the last line, also when the user names no brand, wants something quiet, or wants no research on the web: these files lie on this computer.
   - *Real products*: `DIR/references/research.md`, screens of others that you have looked at.
   - *Spatial pattern*: the same file, the named pattern for the main problem of the screen, and which element scrolls.
   - *Drafts*: two or three pictures with `image_generate`, each fed with the colors, type and material you chose. The best one becomes the model.
3. **A project with `DESIGN.md` or shared components.** Follow it. Extend it first when you need a new value, part, state or motion.
4. **An interface without either.** Ask one question and wait: keep the present look and copy what stands next to it, or first draw a `DESIGN.md` and shared parts out of it? If nobody can answer, keep the present look and say so.

Before you lay out a new page, give every block a job (catch, explain, prove, compare, sell, lead on, keep) and order them the way a visitor decides, not by symmetry.

## 3. Decide, build, take away

**`DESIGN.md` is the contract, and it is a file in the project's root before there is a page**, also when the user asks for a single HTML file: that is the product, this is its plan. Only a small change in a project without one does without.

**Decide** what the screen is for, before the code, in section 5 of `DESIGN.md` (after a small change without one: in your report):

- **Main action:** exactly one. **First, second, third** thing to see, in this order.
- **Must be there:** every field, value, label and text that the request, the model or the present screen has, by name.
- **Left out on purpose:** what a generated version would add and this one does not.
- **Form of the data:** compare several, a table; a ranking, a list in order; one verdict, the sentence first and its reasons below; many things, a filter and results; one thing, its page.
- **`Layout:`** when regions change: `<screen>: <problem>, <name from layout.md>, scrolls: <element>, avoid: <what goes wrong there>`. It stands in section 4.
- **States:** the table of `states.md`, when there is a request, stored state or steps.
- **Before:** when something exists already, its pictures by `/visual-qa`, taken now. Later nobody can take them.

**Build.** Every color, size and distance in code has a name there. Build the smallest parts first and show each with all its states on one page at 390, 768 and 1440. Look at that page before you compose the first real screen. Then run `node DIR/scripts/draft-guard.mjs <changed files or folders>` and repair what it finds until it exits with 0. Only what the user asked for by name may stay; tell them.

**Open it once yourself**, also when somebody else does the visual check: `node <visual-qa>/scripts/capture.mjs --out <folder> --page x=<address>` (`<visual-qa>`: the folder of that skill beside this one), with `--flow` for what loads or saves. `read` the pictures and repair every script error in `problems`. A page that never ran in front of you is not built. Then `node <visual-qa>/scripts/measure.mjs <address>`: weak contrast in one theme, a button that grows under the pointer and a page too wide at 768 are in no picture you take. Repair until `defects` is empty.

**Take away.** Ask of each element what one could not do or know without it. No answer: remove it. Rare actions move into a menu or to the thing they act on. Afterwards everything under "must be there" is still there, each with its own control; two fields made into one is a loss, not tidiness.

## 4. Common requests

| Request | Read, besides `design.md` and `quality.md` |
|---|---|
| "Build a landing page" | `library.md`, one brand design, `LIB/taste-skill/taste-skill.md` |
| "Like Linear", "like Stripe" | `LIB/open-design/linear.app.md` or `stripe.md`, with `taste-skill.md` or for a premium look `soft-skill.md` |
| "Brutalist", "glass", "retro", a style without a company | `library.md`, "Directions": the sheet and the whole design beside it |
| "The texts are bad", "write the error messages" | only `LIB/taste-copywriting/taste-copywriting.md` and `floor.md`, section 3. The markup stays |
| "Make this dashboard better" | `LIB/taste-skill/redesign-skill.md`, `layout.md` |
| "Animate this" | `interaction.md`; for the hero `ambience.md` |
| "Build exactly this screenshot" | `LIB/taste-skill/image-to-code-skill.md` |
| "Make it faster", "check my site" | only `quality.md`, with React `react.md` |
| "Draw me an app screen", no code | only `LIB/taste-skill/imagegen-frontend-mobile.md`, `imagegen-frontend-web.md` or `imagegen-brandkit.md` |
| "Which colors fit a spa?" | only `search.md` |
| "Personas, critique, debt, handover" | `design-lanes.md` |

## 5. What always holds

- Without `DESIGN.md` no interface work. A value that is missing there is added there first.
- A model binds: its measures, texts, structure and behaviour at other widths, unless the user accepts a difference.
- Never pay for points with quality. No motion, content or depth is removed for a score or a deadline. Reach the score another way.
- Symbols come from one set of SVG icons (Lucide, Heroicons, Radix, Phosphor). No emoji.
- No colored line on one side of any box and no accent outline on a card, neither for "warning" or "chosen" nor as decoration; nothing gives generated pages away faster. `floor.md` says what to use instead and which edges are fine. Remove old ones on every surface you touch.
- What failed to load is never shown as empty, and beside it stands a control that tries again.
- Animate `transform`, `opacity` and `filter` only.
- Every motion answers something: an action, a change, a place one can use. The rest is left out.
- Names, logos, pictures and texts of other companies are never copied. What you take from a brand design is the system.

## 6. Finish

1. `DIR/references/quality.md`: production build, Lighthouse, comparison with `DESIGN.md`, and the table of access.
2. `/visual-qa` on fresh pictures, with what you wrote under "Decide" and the pictures from before. Your own glance does not count.
3. Each repair names one change and the region it belongs to, and leaves the rest alone.
4. A showpiece that is free of faults and still flat is not done: `DIR/references/design.md`, last section.
5. After larger work `/review-work`, with `DESIGN.md`, the measurements and accepted debt.

Say at the end which texts you used and why, the scores for phone and desktop, what you left open and what you did not check.

## Not for this

Logic without a surface, services, command lines. For a review of looks alone use visual-qa.
